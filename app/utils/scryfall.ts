// Scryfall's API, for the little that the card file (see stores/cards.ts) can't
// answer: cards newer than the file and the exact printings of a Moxfield export.

import { fetchWithRetry, sleep } from "~/utils/http";
import { frontFaceName, type ScryfallCard } from "~~/shared/card";

const BATCH_SIZE = 75; // Scryfall's limit for /cards/collection identifiers
// Scryfall allows 2 requests per second on /cards/collection
// (https://scryfall.com/docs/api/rate-limits), then blocks the client for a while.
const REQUEST_GAP_MS = 500;
const RETRY = { retry: 1, retryDelay: 1000 };
// Stop after this many failed batches in a row. Scryfall's 429 answers have no
// CORS headers, so the browser hides them and we can't read Retry-After.
const FAILURE_CIRCUIT_BREAK = 2;

export interface ScryfallIdentifier {
  name?: string;
  set?: string;
  collector_number?: string;
}

// Every request takes its turn here: two pages can be loading at the same time,
// and the limit counts them together.
let nextRequestAt = 0;

async function waitForTurn(): Promise<void> {
  const now = Date.now();
  const turn = Math.max(now, nextRequestAt);
  nextRequestAt = turn + REQUEST_GAP_MS;
  if (turn > now) await sleep(turn - now);
}

// `failed` lists the identifiers Scryfall never answered for, as opposed to the
// ones it doesn't know, which are simply missing from `data`.
export async function fetchCards(
  identifiers: ScryfallIdentifier[],
): Promise<{ data: ScryfallCard[]; failed: ScryfallIdentifier[] }> {
  const data: ScryfallCard[] = [];
  const failed: ScryfallIdentifier[] = [];
  let consecutiveFailures = 0;
  for (let i = 0; i < identifiers.length; i += BATCH_SIZE) {
    const batch = identifiers.slice(i, i + BATCH_SIZE);
    if (consecutiveFailures >= FAILURE_CIRCUIT_BREAK) {
      failed.push(...batch);
      continue;
    }
    await waitForTurn();
    try {
      const answer = await fetchWithRetry<{ data: ScryfallCard[] }>(
        "https://api.scryfall.com/cards/collection",
        {
          method: "POST",
          // Scryfall doesn't find "Front // Back" names here, only the front face
          body: {
            identifiers: batch.map((b) => (b.name ? { name: frontFaceName(b.name) } : b)),
          },
          headers: { "Content-Type": "application/json" },
          ...RETRY,
        },
      );
      consecutiveFailures = 0;
      data.push(...answer.data);
    } catch {
      consecutiveFailures += 1;
      failed.push(...batch);
    }
  }
  return { data, failed };
}
