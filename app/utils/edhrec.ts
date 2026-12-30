// Direct browser client for EDHREC. `json.edhrec.com` sends
// `Access-Control-Allow-Origin: *` on GETs, so it works without a proxy as long as
// there are no custom headers that would trigger a preflight.

import { fetchWithRetry } from "~/utils/http";
import { readCache, writeCache } from "~/utils/storage";
import type { AverageCard, EdhrecPage } from "~~/shared/types";

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

// A page of json.edhrec.com. Some slugs answer with the address of the right page
// instead. Null when the page doesn't exist, an error when EDHREC doesn't answer.
async function getPage<T>(path: string): Promise<T | null> {
  const get = (p: string) =>
    fetchWithRetry<T & { redirect?: string }>(`https://json.edhrec.com/pages${p}.json`, {
      retry: 1,
      retryDelay: 500,
    });
  try {
    const page = await get(path);
    return page.redirect ? await get(page.redirect) : page;
  } catch (err) {
    // Missing pages are 403, not 404
    const status = (err as { response?: { status?: number } }).response?.status;
    if (status === 403 || status === 404) return null;
    throw new Error("EDHREC didn't answer. Try again in a moment.");
  }
}

export async function getCommanderPage(slug: string): Promise<EdhrecPage | null> {
  const cached = await readCache<EdhrecPage>("edhrec", slug, ONE_DAY_MS);
  if (cached) return cached;
  const page = await getPage<EdhrecPage>(`/commanders/${slug}`);
  if (!page) return null;
  // Only what the app uses: a page is over 100 kB, and the commanders page keeps many
  const { creature, instant, sorcery, artifact, enchantment, battle, planeswalker } = page;
  const types = { creature, instant, sorcery, artifact, enchantment, battle, planeswalker };
  const cardlists = page.container?.json_dict?.cardlists?.map(({ tag, header, cardviews }) => ({
    tag,
    header,
    cardviews: cardviews.map(({ id, name, num_decks, potential_decks }) => ({
      id,
      name,
      num_decks,
      potential_decks,
    })),
  }));
  const slim: EdhrecPage = {
    ...types,
    land: page.land,
    nonbasic: page.nonbasic,
    container: { json_dict: { cardlists } },
  };
  await writeCache("edhrec", slug, slim);
  return slim;
}

// The average deck of a commander, without the commander: 99 cards. The budget version
// comes first, because its cards are the ones people have in a box or can buy for
// little. The expensive ones stay in the recommendations.
export async function getAverageDeck(slug: string): Promise<AverageCard[] | null> {
  const cached = await readCache<AverageCard[]>("edhrec-budget", slug, ONE_DAY_MS);
  if (cached) return cached;
  type AverageDeckPage = { deck?: { cards?: Record<string, Array<[string, number]>> } };
  const budget = await getPage<AverageDeckPage>(`/average-decks/${slug}/budget`);
  const page = budget?.deck?.cards
    ? budget
    : await getPage<AverageDeckPage>(`/average-decks/${slug}`);
  if (!page?.deck?.cards) return null;
  const cards = Object.entries(page.deck.cards).flatMap(([type, list]) =>
    list.map(([name, quantity]) => ({ name, quantity, type })),
  );
  await writeCache("edhrec-budget", slug, cards);
  return cards;
}
