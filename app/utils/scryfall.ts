// Direct browser client for Scryfall. Mirrors the removed
// `server/api/scryfall/*` endpoints but runs against the user's browser
// cache (IndexedDB) instead of a disk cache. Scryfall's public API is
// CORS-enabled (verified) so no proxy is needed.

import { fetchWithRetry, sleep } from "~/utils/http";
import { cardKey, frontFaceName } from "~/utils/slug";
import { readCache, writeCache, writeCacheMany } from "~/utils/storage";
import type { ScryfallCard } from "~~/shared/types";

const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const BATCH_SIZE = 75; // Scryfall's limit for /cards/collection identifiers
// Scryfall allows 2 requests per second on /cards/collection, /cards/search
// and /cards/named (https://scryfall.com/docs/api/rate-limits), then blocks the
// client for a while.
const REQUEST_GAP_MS = 500;
const RETRY = { retry: 1, retryDelay: 1000 };
// Stop issuing new Scryfall batches after this many back-to-back network
// failures. Scryfall's 429 responses don't include CORS headers, which
// means the browser refuses us the response entirely and our retry logic
// can't read Retry-After. Rather than hammer the API while throttled, bail
// out of the remaining batches and let the caller surface the gap.
const FAILURE_CIRCUIT_BREAK = 2;

// Scryfall's /cards/collection endpoint accepts any of these identifier
// shapes per entry; we use `id` for collection enrichment, `name` for
// plain-text deck list imports, and `{set, collector_number}` for
// Moxfield exports which carry neither a Scryfall ID nor just a name.
export interface ScryfallIdentifier {
  id?: string;
  name?: string;
  set?: string;
  collector_number?: string;
}

// Every request takes its turn here: two pages can be loading at the same time
// (e.g. /collection still resolving while the user opens /commander), and the
// limit counts them together.
let nextRequestAt = 0;

async function waitForTurn(): Promise<void> {
  const now = Date.now();
  const turn = Math.max(now, nextRequestAt);
  nextRequestAt = turn + REQUEST_GAP_MS;
  if (turn > now) await sleep(turn - now);
}

// Batched lookup mirroring the old `/api/scryfall/collection` POST.
// Cache-first; only un-cached identifiers hit Scryfall. Writes each result
// under both `id:` and `name:` keys so future lookups hit regardless of which
// identifier type they use. `failed` lists the identifiers Scryfall never
// answered for, as opposed to the ones it doesn't know (`notFound`).
//
// Optional progress hook: called after each stage the resolver completes,
// so callers can drive a determinate progress bar. `loaded` is the count
// of identifiers that have either hit the cache or come back from a
// Scryfall batch (successful or not) — it monotonically increases toward
// `total`. Called at least once with the initial cache sweep so the UI
// can show a nonzero starting state.
export type OnResolveProgress = (loaded: number, total: number) => void;

export async function resolveIdentifiers(
  identifiers: ScryfallIdentifier[],
  opts: { onProgress?: OnResolveProgress } = {},
): Promise<{
  data: ScryfallCard[];
  notFound: ScryfallIdentifier[];
  failed: ScryfallIdentifier[];
}> {
  const results: ScryfallCard[] = [];
  const notFound: ScryfallIdentifier[] = [];
  const failed: ScryfallIdentifier[] = [];
  const toFetch: ScryfallIdentifier[] = [];
  const total = identifiers.length;

  for (const ident of identifiers) {
    const cached = ident.id
      ? await readCache<ScryfallCard>("scryfall-card", `id:${ident.id}`, ONE_WEEK_MS)
      : ident.name
        ? await readCache<ScryfallCard>("scryfall-name", `name:${cardKey(ident.name)}`, ONE_WEEK_MS)
        : null;
    if (cached) {
      results.push(cached);
      continue;
    }
    // Accept any identifier shape Scryfall supports: {id}, {name}, or
    // {set, collector_number}. The last one is used by the Moxfield
    // importer and has no cache key, so it always falls through to fetch.
    if (ident.name) {
      // Scryfall doesn't find "Front // Back" names here, only the front face.
      toFetch.push({ name: frontFaceName(ident.name) });
    } else if (ident.id || (ident.set && ident.collector_number)) {
      toFetch.push(ident);
    }
  }

  // Everything not in `toFetch` was either cached or undecodable — either
  // way, "done" from the progress bar's perspective.
  let loaded = total - toFetch.length;
  opts.onProgress?.(loaded, total);

  let consecutiveFailures = 0;
  for (let i = 0; i < toFetch.length; i += BATCH_SIZE) {
    const batch = toFetch.slice(i, i + BATCH_SIZE);
    if (consecutiveFailures >= FAILURE_CIRCUIT_BREAK) {
      // We're almost certainly being rate-limited; bail on the remaining
      // batches and let the caller report the gap via `failed`.
      failed.push(...batch);
      loaded += batch.length;
      opts.onProgress?.(loaded, total);
      continue;
    }
    await waitForTurn();
    try {
      const resp = await fetchWithRetry<{
        data: ScryfallCard[];
        not_found?: ScryfallIdentifier[];
      }>("https://api.scryfall.com/cards/collection", {
        method: "POST",
        body: { identifiers: batch },
        headers: { "Content-Type": "application/json" },
        ...RETRY,
      });
      consecutiveFailures = 0;
      const writes: Array<{ namespace: string; key: string; value: ScryfallCard }> = [];
      for (const card of resp.data) {
        if (card.id) writes.push({ namespace: "scryfall-card", key: `id:${card.id}`, value: card });
        if (card.name) {
          writes.push({
            namespace: "scryfall-name",
            key: `name:${cardKey(card.name)}`,
            value: card,
          });
        }
        results.push(card);
      }
      await writeCacheMany(writes);
      if (resp.not_found?.length) notFound.push(...resp.not_found);
      loaded += batch.length;
      opts.onProgress?.(loaded, total);
    } catch {
      consecutiveFailures += 1;
      failed.push(...batch);
      loaded += batch.length;
      opts.onProgress?.(loaded, total);
      // A cool-down period longer than the normal batch gap gives the
      // rate-limit window time to slide if we're only briefly throttled.
      await sleep(1000);
    }
  }

  return { data: results, notFound, failed };
}

// Universal "list of cards eligible to be a commander" catalog. Not per-user:
// it's Scryfall's global answer to `is:commander`, which covers legendary
// creatures, vehicles and spacecraft, and the planeswalkers that say they can be
// your commander. Non-creature Backgrounds are left out: they only work next to
// another commander.
// We fetch + cache once (7-day TTL) and intersect locally with each user's
// collection. Avoids a per-user full-collection enrichment round-trip on
// the /commander page — the page only needs to know which OF the user's
// names are commanders, and that's a local Set intersection once the
// catalog is in memory.
//
// At ~4 000 commanders across Magic's history, ~175 per Scryfall page, this is
// ~23 paginated GETs on a cold cache. Subsequent visits (same user, same device,
// within 7 days) hit IndexedDB and skip the network entirely.
//
// Change the key together with the query, so old cached lists are not reused.
const COMMANDER_CATALOG_KEY = "v2";
const COMMANDER_CATALOG_QUERY = "is:commander (type:creature or -type:background)";

interface ScryfallSearchResponse {
  data: ScryfallCard[];
  has_more: boolean;
  next_page?: string;
}

// `complete` is false when a page failed: the caller gets what arrived, but it
// isn't cached, so the next visit asks again.
export async function fetchCommanderCatalog(): Promise<{
  cards: ScryfallCard[];
  complete: boolean;
}> {
  const cached = await readCache<ScryfallCard[]>(
    "scryfall-commanders",
    COMMANDER_CATALOG_KEY,
    ONE_WEEK_MS,
  );
  if (cached) return { cards: cached, complete: true };

  const all: ScryfallCard[] = [];
  let url: string | undefined =
    `https://api.scryfall.com/cards/search?q=${encodeURIComponent(COMMANDER_CATALOG_QUERY)}&unique=cards&order=edhrec`;
  let complete = true;
  let pages = 0;
  while (url) {
    await waitForTurn();
    try {
      const resp: ScryfallSearchResponse = await fetchWithRetry<ScryfallSearchResponse>(url, RETRY);
      all.push(...resp.data);
      url = resp.has_more ? resp.next_page : undefined;
      pages += 1;
      // Safety cap: Scryfall's commander pool grows over time; this keeps
      // us from a runaway loop if their API ever lied about `has_more`.
      if (pages > 40) break;
    } catch {
      complete = false;
      break;
    }
  }

  if (complete) await writeCache("scryfall-commanders", COMMANDER_CATALOG_KEY, all);
  return { cards: all, complete };
}
