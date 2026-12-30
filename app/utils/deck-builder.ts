// Builds a deck for a commander out of the cards the user owns.
//
// The model is EDHREC's average deck for the commander: a real mix of lands, ramp,
// removal and theme cards, already balanced.
//  1. Its cards that the user owns go in.
//  2. Another owned card that EDHREC recommends for the commander replaces a missing
//     one when it does a similar job.
//  3. What is still missing becomes a slot, with the ideal card to buy and the closest
//     card in the collection to play right away.
//
// Pure function: no store and no network, so changing a rule rebuilds instantly.

import { BASIC_BY_COLOR, isBasicLand, isLand, typeGroup } from "~/utils/card-types";
import { cardKey } from "~/utils/slug";
import { type Card, UNRANKED } from "~~/shared/card";
import type {
  AverageCard,
  BuildRules,
  CollectionCard,
  DeckCard,
  DeckSlot,
  EdhrecPage,
} from "~~/shared/types";

export const DECK_SIZE = 100;
export const LAND_RANGE = { min: 28, max: 42 };
// The highest value of the slider, which stands for "no limit"
export const NO_MANA_LIMIT = 10;

// Below this score a recommended card is too different from the one it replaces
const MIN_SIMILARITY = 0.7;
// A creature type is the theme of the deck when this many ideal creatures have it
const TRIBE_SIZE = 8;

export interface BuildRequest {
  colors: string[];
  page: EdhrecPage;
  averageDeck: AverageCard[] | null;
  // The commander and the cards the user added by hand
  kept: DeckCard[];
  // Names of the cards the user took out of the deck
  removed: string[];
  owned: Map<string, CollectionCard>;
  find: (name: string) => Card | undefined;
  rules: BuildRules;
}

// A card of the ideal deck, or an owned card that could replace one
interface Candidate {
  card: Card;
  inclusion: number;
}

export function defaultRules(page: EdhrecPage, averageDeck: AverageCard[] | null): BuildRules {
  const averageLands = averageDeck
    ?.filter((c) => c.type === "Land")
    .reduce((n, c) => n + c.quantity, 0);
  const lands = averageLands || page.land || 36;
  return {
    landTarget: Math.min(LAND_RANGE.max, Math.max(LAND_RANGE.min, lands)),
    maxManaValue: NO_MANA_LIMIT,
  };
}

export function buildDeck(request: BuildRequest): { cards: DeckCard[]; slots: DeckSlot[] } {
  const { page, averageDeck, kept, removed, owned, find, rules } = request;
  const identity = new Set(request.colors);

  // Attractions and stickers are legal, but they are played from outside the deck
  const isPlayable = (card: Card) =>
    !card.notLegal &&
    !/Attraction|Stickers/.test(card.type) &&
    card.colors.every((c) => identity.has(c)) &&
    (!card.needsColorless || identity.size === 0) &&
    (isLand(card) || rules.maxManaValue >= NO_MANA_LIMIT || card.manaValue <= rules.maxManaValue);

  // --- What EDHREC recommends, the most played first
  const recommended = new Map<string, Candidate>();
  for (const { name, num_decks, potential_decks } of page.container?.json_dict?.cardlists?.flatMap(
    (list) => list.cardviews,
  ) ?? []) {
    const card = find(name);
    if (!card || recommended.has(cardKey(name))) continue;
    recommended.set(cardKey(name), {
      card,
      inclusion: potential_decks ? num_decks / potential_decks : 0,
    });
  }
  const recommendations = [...recommended.values()]
    .filter(({ card }) => isPlayable(card) && !isBasicLand(card))
    .sort((a, b) => b.inclusion - a.inclusion);
  const withInclusion = (card: Card): Candidate => ({
    card,
    inclusion: recommended.get(cardKey(card.name))?.inclusion ?? 0,
  });

  const used = new Set([...kept.map((c) => c.name), ...removed].map(cardKey));
  const isFree = ({ card }: Candidate) => !used.has(cardKey(card.name));
  const count = (cards: DeckCard[]) => cards.reduce((n, c) => n + (c.quantity ?? 1), 0);

  // --- The ideal deck, fitted to the rules and to the cards that stay
  const average = (averageDeck ?? []).flatMap((c) => {
    const card = find(c.name);
    return card ? [{ ...withInclusion(card), quantity: c.quantity }] : [];
  });
  const landBudget = Math.max(
    0,
    rules.landTarget - count(kept.filter((c) => isLand(find(c.name)))),
  );
  const spellBudget = Math.max(
    0,
    DECK_SIZE - rules.landTarget - count(kept.filter((c) => !isLand(find(c.name)))),
  );

  const idealSpells = pick(
    average.filter(({ card }) => !isLand(card) && isPlayable(card)).filter(isFree),
    recommendations.filter(({ card }) => !isLand(card)).filter(isFree),
    spellBudget,
    averageDeck ? undefined : typeLimits(page),
  );
  // Without an average deck, EDHREC still says how many lands aren't basics
  const nonbasicBudget = averageDeck
    ? 0
    : Math.min(landBudget, page.nonbasic ?? Math.floor(landBudget / 2));
  const idealLands = pick(
    average.filter(({ card }) => isLand(card) && !isBasicLand(card)).filter(isFree),
    recommendations
      .filter(({ card }) => isLand(card))
      .filter(isFree)
      .slice(0, nonbasicBudget),
    averageDeck ? landBudget : nonbasicBudget,
  );
  const basics = basicsDealer(request.colors, average);

  // --- 1. Ideal cards the user owns
  const cards: DeckCard[] = [];
  const add = ({ card, inclusion }: Candidate, source: DeckCard["source"]) => {
    used.add(cardKey(card.name));
    cards.push({
      name: card.name,
      scryfallId: owned.get(cardKey(card.name))?.scryfallId || card.id,
      category: typeGroup(card.type).toLowerCase(),
      fromCollection: true,
      inclusion: inclusion || undefined,
      quantity: 1,
      source,
    });
  };
  const isOwned = ({ card }: Candidate) => owned.has(cardKey(card.name));
  for (const ideal of [...idealSpells, ...idealLands]) if (isOwned(ideal)) add(ideal, "edhrec");

  // --- 2. Other owned recommendations with a similar job
  const tribes = findTribes(idealSpells);
  let openSpells = idealSpells.filter(isFree);
  const pairs = recommendations
    .filter((c) => !isLand(c.card) && isOwned(c) && isFree(c))
    .flatMap((candidate) =>
      openSpells.map((ideal) => ({
        ideal,
        candidate,
        score: similarity(ideal.card, candidate.card, tribes) + 1.5 * candidate.inclusion,
      })),
    )
    .filter(({ score }) => score >= MIN_SIMILARITY)
    .sort((a, b) => b.score - a.score);
  const replaced = new Set<Candidate>();
  for (const { ideal, candidate } of pairs) {
    if (replaced.has(ideal) || !isFree(candidate)) continue;
    replaced.add(ideal);
    add(candidate, "edhrec");
  }
  openSpells = openSpells.filter((ideal) => !replaced.has(ideal));

  const openLands = idealLands.filter(isFree);
  for (const land of recommendations.filter((c) => isLand(c.card) && isOwned(c) && isFree(c))) {
    // The least played of the missing lands gives way
    if (openLands.pop()) add(land, "edhrec");
  }
  for (let i = idealLands.length; i < landBudget; i++) basics.deal();
  for (const [name, quantity] of basics.dealt) {
    cards.push({
      name,
      scryfallId: owned.get(cardKey(name))?.scryfallId || find(name)?.id,
      category: "lands",
      // Everybody has basic lands, also when they aren't in the list
      fromCollection: true,
      quantity,
      source: "edhrec",
    });
  }

  // --- 3. Slots: the closest owned card, whatever EDHREC says about it
  const spares = [...owned.keys()].flatMap((key) => {
    const card = find(key);
    return card && !used.has(key) && isPlayable(card) && !isBasicLand(card)
      ? [{ card, inclusion: 0 }]
      : [];
  });
  const spareSpells = spares.filter(({ card }) => !isLand(card));
  // A land with a single color is no better than a basic
  const spareLands = spares
    .filter(({ card }) => isLand(card) && card.colors.length > 1)
    .sort((a, b) => a.card.rank - b.card.rank);

  const slots: DeckSlot[] = [];
  const addSlot = ({ card, inclusion }: Candidate, substitute: DeckSlot["owned"]) => {
    if (substitute) used.add(cardKey(substitute.name));
    slots.push({
      ideal: { name: card.name, scryfallId: card.id, inclusion },
      owned: substitute,
      pick: "fill",
    });
  };
  // Cards with a job choose first: few owned cards can do it
  openSpells.sort(
    (a, b) =>
      Number(b.card.roles.length > 0) - Number(a.card.roles.length > 0) ||
      b.inclusion - a.inclusion,
  );
  for (const ideal of openSpells) {
    const best = closest(ideal.card, spareSpells.filter(isFree), tribes);
    addSlot(
      ideal,
      best && {
        name: best.name,
        scryfallId: owned.get(cardKey(best.name))?.scryfallId || best.id,
        match: doesSameJob(ideal.card, best, tribes) ? "good" : "filler",
      },
    );
  }
  for (const ideal of openLands) {
    const land = spareLands.find(isFree)?.card;
    const name = land?.name ?? basics.deal();
    addSlot(ideal, {
      name,
      scryfallId: owned.get(cardKey(name))?.scryfallId || find(name)?.id,
      match: "good",
    });
  }
  slots.sort((a, b) => b.ideal.inclusion - a.ideal.inclusion);

  // Commanders with very few decks don't have enough recommendations
  const missing = DECK_SIZE - count(kept) - count(cards) - slots.length;
  const popular = spareSpells.filter(isFree).sort((a, b) => a.card.rank - b.card.rank);
  for (const spare of popular.slice(0, Math.max(0, missing))) add(spare, "filler");

  return { cards: [...kept, ...cards], slots };
}

// Takes `amount` cards, from `first` and then from `more`, the most played ones.
function pick(
  first: Candidate[],
  more: Candidate[],
  amount: number,
  limits?: Record<string, number>,
): Candidate[] {
  const byInclusion = (a: Candidate, b: Candidate) => b.inclusion - a.inclusion;
  const picked = [...first].sort(byInclusion).slice(0, amount);
  const names = new Set(picked.map((c) => c.card.name));
  const counts: Record<string, number> = {};
  // The second round ignores the limits, in case they leave the deck short
  for (const useLimits of limits ? [true, false] : [false]) {
    for (const candidate of more) {
      if (picked.length >= amount) break;
      if (names.has(candidate.card.name)) continue;
      const type = typeGroup(candidate.card.type);
      if (useLimits && (counts[type] ?? 0) >= (limits?.[type] ?? 0)) continue;
      counts[type] = (counts[type] ?? 0) + 1;
      names.add(candidate.card.name);
      picked.push(candidate);
    }
  }
  return picked.sort(byInclusion);
}

function typeLimits(page: EdhrecPage): Record<string, number> {
  return {
    Creatures: page.creature ?? 0,
    Instants: page.instant ?? 0,
    Sorceries: page.sorcery ?? 0,
    Artifacts: page.artifact ?? 0,
    Enchantments: page.enchantment ?? 0,
    Planeswalkers: page.planeswalker ?? 0,
    Battles: page.battle ?? 0,
  };
}

// Deals basic lands one at a time in the proportions of the average deck. A color
// without basics there still gets a few, and without an average they are all equal.
function basicsDealer(colors: string[], average: Array<Candidate & { quantity: number }>) {
  const weights = new Map<string, number>();
  for (const color of colors.length ? colors : ["C"]) weights.set(BASIC_BY_COLOR[color] ?? "", 0.5);
  for (const { card, quantity } of average) {
    if (!isBasicLand(card)) continue;
    // Snow-covered lands only matter in decks built around them
    const name = card.name.replace("Snow-Covered ", "");
    weights.set(name, (weights.get(name) ?? 0) + quantity);
  }
  const dealt = new Map<string, number>();
  return {
    dealt,
    deal(): string {
      const share = (name: string) => (weights.get(name) ?? 0) / ((dealt.get(name) ?? 0) + 1);
      const [best = ""] = [...weights.keys()].sort((a, b) => share(b) - share(a));
      dealt.set(best, (dealt.get(best) ?? 0) + 1);
      return best;
    },
  };
}

function creatureTypes(card: Card): string[] {
  return card.type.includes("Creature") ? (card.type.split(" — ")[1]?.split(" ") ?? []) : [];
}

function findTribes(ideal: Candidate[]): Set<string> {
  const counts = new Map<string, number>();
  for (const { card } of ideal) {
    for (const type of creatureTypes(card)) counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, n]) => n >= TRIBE_SIZE).map(([type]) => type));
}

function shareTribe(a: Card, b: Card, tribes: Set<string>): boolean {
  const types = creatureTypes(b);
  return creatureTypes(a).some((type) => tribes.has(type) && types.includes(type));
}

function similarity(ideal: Card, other: Card, tribes: Set<string>): number {
  let score = other.roles.length ? 0.3 : 0.6;
  if (ideal.roles.length) {
    score = ideal.roles.filter((r) => other.roles.includes(r)).length / ideal.roles.length;
  }
  if (typeGroup(ideal.type) === typeGroup(other.type)) score += 0.5;
  if (shareTribe(ideal, other, tribes)) score += 0.5;
  return score - 0.1 * Math.abs(ideal.manaValue - other.manaValue);
}

function doesSameJob(ideal: Card, other: Card, tribes: Set<string>): boolean {
  return ideal.roles.some((r) => other.roles.includes(r)) || shareTribe(ideal, other, tribes);
}

// Popularity breaks the ties: between two cards that do the same, the more played one
function closest(ideal: Card, spares: Candidate[], tribes: Set<string>): Card | undefined {
  let best: Card | undefined;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const { card } of spares) {
    const score = similarity(ideal, card, tribes) - Math.log10(Math.min(card.rank, UNRANKED)) / 6;
    if (score > bestScore) [best, bestScore] = [card, score];
  }
  return best;
}
