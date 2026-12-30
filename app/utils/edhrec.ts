// Direct browser client for EDHREC. Mirrors the removed server endpoints
// `/api/edhrec/commander/[slug]` and `/api/edhrec/ranks`. `json.edhrec.com`
// sends `Access-Control-Allow-Origin: *` on GETs (verified), so we can call
// it from the browser without a proxy as long as we don't send custom
// headers that'd trigger a preflight.

import { runWithConcurrency } from "~/utils/concurrency";
import { fetchWithRetry } from "~/utils/http";
import { readCache, writeCache } from "~/utils/storage";
import type { AverageCard, EdhrecPage, TopCommander } from "~~/shared/types";

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const RANKS_CONCURRENCY = 4;

// A page of json.edhrec.com. Some slugs, such as the ones of partner pairs, answer
// with the address of the right page instead. Null when there is no page.
async function getPage<T>(path: string): Promise<T | null> {
  const get = (p: string) =>
    fetchWithRetry<T & { redirect?: string }>(`https://json.edhrec.com/pages${p}.json`, {
      retry: 1,
      retryDelay: 500,
    });
  try {
    const page = await get(path);
    return page.redirect ? await get(page.redirect) : page;
  } catch {
    return null;
  }
}

export async function getCommanderPage(slug: string): Promise<EdhrecPage | null> {
  const cached = await readCache<EdhrecPage>("edhrec", slug, ONE_DAY_MS);
  if (cached) return cached;
  const page = await getPage<EdhrecPage>(`/commanders/${slug}`);
  if (page) await writeCache("edhrec", slug, page);
  return page;
}

// The average deck of a commander, without the commander: 99 cards.
export async function getAverageDeck(slug: string): Promise<AverageCard[] | null> {
  const cached = await readCache<AverageCard[]>("edhrec-average", slug, ONE_DAY_MS);
  if (cached) return cached;
  const page = await getPage<{ deck?: { cards?: Record<string, Array<[string, number]>> } }>(
    `/average-decks/${slug}`,
  );
  if (!page?.deck?.cards) return null;
  const cards = Object.entries(page.deck.cards).flatMap(([type, list]) =>
    list.map(([name, quantity]) => ({ name, quantity, type })),
  );
  await writeCache("edhrec-average", slug, cards);
  return cards;
}

// EDHREC's top-list endpoints. Each returns ~100 commanders by inclusion
// over the given window, in `container.json_dict.cardlists[0].cardviews`.
// Per-entry shape only carries name/sanitized/id/inclusion/rank — no
// color_identity, no image_uris (CardImage builds the CDN URL from
// scryfallId so the missing image_uris is fine).
type TopListEntry = {
  id?: string;
  name?: string;
  sanitized?: string;
  inclusion?: number;
  num_decks?: number;
  rank?: number;
};

type TopListPage = {
  container?: {
    json_dict?: {
      cardlists?: Array<{ cardviews?: TopListEntry[] }>;
    };
  };
};

async function fetchTopWindow(window: "year" | "month"): Promise<TopCommander[]> {
  const cached = await readCache<TopCommander[]>("edhrec-top", window, ONE_DAY_MS);
  if (cached) return cached;
  try {
    const data = await fetchWithRetry<TopListPage>(
      `https://json.edhrec.com/pages/commanders/${window}.json`,
      { retry: 1, retryDelay: 500 },
    );
    const out: TopCommander[] = [];
    for (const list of data.container?.json_dict?.cardlists ?? []) {
      for (const cv of list.cardviews ?? []) {
        if (!cv.name || !cv.sanitized || !cv.id) continue;
        out.push({
          name: cv.name,
          slug: cv.sanitized,
          scryfallId: cv.id,
          colorIdentity: [],
          inclusion: cv.inclusion ?? cv.num_decks ?? 0,
          rank: cv.rank ?? Number.MAX_SAFE_INTEGER,
        });
      }
    }
    await writeCache("edhrec-top", window, out);
    return out;
  } catch {
    return [];
  }
}

// Pre-fetched list of popular commanders, sourced from EDHREC's
// past-year + past-month top lists and deduped by canonical slug. Used
// by /explore as the search/typeahead pool. Cached per window for 1 day.
//
// Limited to ~150-300 commanders by EDHREC's API shape — for less popular
// commanders the page falls back to a free-text "try this name anyway"
// path that resolves the slug directly against EDHREC.
export async function getTopCommanders(): Promise<TopCommander[]> {
  const [year, month] = await Promise.all([fetchTopWindow("year"), fetchTopWindow("month")]);
  const bySlug = new Map<string, TopCommander>();
  for (const c of [...year, ...month]) {
    const existing = bySlug.get(c.slug);
    if (!existing || c.rank < existing.rank) bySlug.set(c.slug, c);
  }
  return Array.from(bySlug.values()).sort((a, b) => a.rank - b.rank);
}

// EDHREC's per-color-identity top-list slugs. Each endpoint
// (`json.edhrec.com/pages/commanders/<slug>.json`) returns ~100 commanders
// by inclusion within that color identity. Verified with WebFetch — the
// hyphenless color codes (`wu`, `wubrg`) redirect to these guild names.
const COLOR_BUCKET_SLUGS = [
  "colorless",
  "five-color",
  "mono-white",
  "mono-blue",
  "mono-black",
  "mono-red",
  "mono-green",
  // 2-color
  "azorius",
  "dimir",
  "rakdos",
  "gruul",
  "selesnya",
  "orzhov",
  "izzet",
  "golgari",
  "boros",
  "simic",
  // 3-color
  "esper",
  "grixis",
  "jund",
  "naya",
  "bant",
  "mardu",
  "temur",
  "abzan",
  "jeskai",
  "sultai",
  // 4-color
  "glint-eye",
  "ink-treader",
  "dune-brood",
  "witch-maw",
  "yore-tiller",
] as const;

// Top-N commanders by inclusion across EDHREC's 32 per-color-identity top
// lists, deduped by slug. Caches the full deduped list (1-day TTL) so
// subsequent calls and re-slices are instant. Used by /match to score
// every commander's buildability against the user's collection.
//
// `complete` is false when some of those lists didn't load. The result is still
// usable, but it isn't cached, so the next call tries the missing ones again.
//
// Cold cache: 32 top-list fetches at 4-way concurrency / 250 ms cooldown
// (via fetchTopBucket's cache miss path) ≈ 2 s real-world.
export async function getColorBucketedTopCommanders(
  limit = 500,
): Promise<{ commanders: TopCommander[]; complete: boolean }> {
  const cacheKey = `bucketed-top:v1`;
  const cached = await readCache<TopCommander[]>("edhrec-top", cacheKey, ONE_DAY_MS);
  if (cached) return { commanders: cached.slice(0, limit), complete: true };

  const lists = await runWithConcurrency(
    [...COLOR_BUCKET_SLUGS],
    RANKS_CONCURRENCY,
    fetchTopBucket,
  );
  const bySlug = new Map<string, TopCommander>();
  for (const list of lists) {
    for (const c of list ?? []) {
      const existing = bySlug.get(c.slug);
      if (!existing || c.inclusion > existing.inclusion) bySlug.set(c.slug, c);
    }
  }
  const sorted = Array.from(bySlug.values()).sort((a, b) => b.inclusion - a.inclusion);
  const complete = lists.every((list) => list !== null);
  if (complete) await writeCache("edhrec-top", cacheKey, sorted);
  return { commanders: sorted.slice(0, limit), complete };
}

// Fetches one per-color-identity top list. Same response shape as
// fetchTopWindow (top lists by window vs. by color identity share the
// `cardlists[0].cardviews` layout). Cached per slug 1 day. Null on failure.
async function fetchTopBucket(slug: string): Promise<TopCommander[] | null> {
  const cached = await readCache<TopCommander[]>("edhrec-bucket", slug, ONE_DAY_MS);
  if (cached) return cached;
  try {
    const data = await fetchWithRetry<TopListPage>(
      `https://json.edhrec.com/pages/commanders/${slug}.json`,
      { retry: 1, retryDelay: 500 },
    );
    const out: TopCommander[] = [];
    for (const list of data.container?.json_dict?.cardlists ?? []) {
      for (const cv of list.cardviews ?? []) {
        if (!cv.name || !cv.sanitized || !cv.id) continue;
        out.push({
          name: cv.name,
          slug: cv.sanitized,
          scryfallId: cv.id,
          colorIdentity: [],
          inclusion: cv.inclusion ?? cv.num_decks ?? 0,
          rank: cv.rank ?? Number.MAX_SAFE_INTEGER,
        });
      }
    }
    await writeCache("edhrec-bucket", slug, out);
    return out;
  } catch {
    return null;
  }
}
