// Builds a deck for a commander out of the cards the user owns.
//
// The model is EDHREC's average deck for the commander, in its budget version: a real
// mix of lands, ramp, removal and theme cards, already balanced.
//  1. Its cards that the user owns go in.
//  2. Another owned card that EDHREC recommends for the commander replaces a missing
//     one when it does a similar job.
//  3. What is still missing becomes a slot, with the ideal card to buy and the best
//     card in the collection to play right away.
//  4. The basic lands come last, in the colors that the deck needs.
//
// Pure function: no store and no network, so changing a rule rebuilds instantly.

import { BASIC_BY_COLOR, isBasicLand, isLand, typeGroup, typeWords } from "~/utils/card-types";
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
// A word of the type line ("Vampire", "Artifact") is a theme of the deck when this many
// ideal cards have it, and it's this many times more common than among all cards
const THEME_CARDS = 8;
const THEME_LIFT = 2;
// A card with {X} in its cost is usually played for about this much more
const TYPICAL_X = 3;
// A substitute whose cost is further away than this isn't a good one
const MAX_MANA_GAP = 2;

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
  // How common a word is in the type lines of all cards, from 0 to 1
  typeShare: (word: string) => number;
  rules: BuildRules;
}

type Theme = Map<string, number>;

// A card of the ideal deck, or an owned card that could replace one
interface Candidate {
  card: Card;
  inclusion: number;
  // More than one only for cards like Rat Colony
  copies: number;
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
  const { page, averageDeck, kept, removed, owned, find, typeShare, rules } = request;
  const identity = new Set(request.colors);
  const ownedCopies = (card: Card) => owned.get(cardKey(card.name))?.quantity ?? 0;
  const isOwned = ({ card }: Candidate) => owned.has(cardKey(card.name));

  // --- What EDHREC recommends, the most played first
  const inclusions = new Map<string, number>();
  for (const { name, num_decks, potential_decks } of page.container?.json_dict?.cardlists?.flatMap(
    (list) => list.cardviews,
  ) ?? []) {
    const key = cardKey(name);
    if (!inclusions.has(key))
      inclusions.set(key, potential_decks ? num_decks / potential_decks : 0);
  }
  const averageKeys = new Set(averageDeck?.map((c) => cardKey(c.name)));
  const toCandidate = (card: Card, quantity = 1): Candidate => ({
    card,
    inclusion: inclusions.get(cardKey(card.name)) ?? 0,
    copies: quantity > 1 ? Math.max(1, Math.min(quantity, ownedCopies(card))) : 1,
  });

  const isPlayable = (card: Card) => {
    const key = cardKey(card.name);
    return (
      !card.notLegal &&
      // Attractions and stickers are legal, but they are played from outside the deck
      !/Attraction|Stickers/.test(card.type) &&
      card.colors.every((c) => identity.has(c)) &&
      // {C} in the cost is fine when others play the card with this commander
      (!card.needsColorless || !identity.size || inclusions.has(key) || averageKeys.has(key)) &&
      (isLand(card) || rules.maxManaValue >= NO_MANA_LIMIT || card.manaValue <= rules.maxManaValue)
    );
  };

  const recommendations = [...inclusions.keys()]
    .flatMap((key) => find(key) ?? [])
    .filter((card) => isPlayable(card) && !isBasicLand(card))
    .map((card) => toCandidate(card))
    .sort((a, b) => b.inclusion - a.inclusion);
  const average = (averageDeck ?? []).flatMap(({ name, quantity }) => {
    const card = find(name);
    return card && isPlayable(card) && !isBasicLand(card) ? [toCandidate(card, quantity)] : [];
  });

  const used = new Set([...kept.map((c) => c.name), ...removed].map(cardKey));
  const isFree = ({ card }: Candidate) => !used.has(cardKey(card.name));
  const isSpell = ({ card }: Candidate) => !isLand(card);
  const isLandCard = ({ card }: Candidate) => isLand(card);

  // --- The ideal deck, fitted to the rules and to the cards that stay
  const keptLands = countCopies(kept.filter((c) => isLand(find(c.name))));
  const landBudget = Math.max(0, rules.landTarget - keptLands);
  const spellBudget = Math.max(0, DECK_SIZE - rules.landTarget - (countCopies(kept) - keptLands));

  const idealSpells = pick(
    average.filter(isSpell).filter(isFree),
    recommendations.filter(isSpell).filter(isFree),
    spellBudget,
    averageDeck ? undefined : typeLimits(page),
  );
  // Without an average deck, EDHREC still says how many lands aren't basics
  const nonbasicBudget = averageDeck
    ? 0
    : Math.min(landBudget, page.nonbasic ?? Math.floor(landBudget / 2));
  const idealLands = pick(
    average.filter(isLandCard).filter(isFree),
    recommendations.filter(isLandCard).filter(isFree).slice(0, nonbasicBudget),
    averageDeck ? landBudget : nonbasicBudget,
  );

  // --- 1. Ideal cards the user owns
  const cards: DeckCard[] = [];
  const add = ({ card, inclusion, copies }: Candidate, source: DeckCard["source"]) => {
    used.add(cardKey(card.name));
    cards.push({
      name: card.name,
      scryfallId: owned.get(cardKey(card.name))?.scryfallId || card.id,
      category: typeGroup(card.type).toLowerCase(),
      fromCollection: true,
      inclusion: inclusion || undefined,
      quantity: copies,
      source,
    });
  };
  for (const ideal of [...idealSpells, ...idealLands]) if (isOwned(ideal)) add(ideal, "edhrec");

  // --- 2. Other owned recommendations with a similar job
  const theme = findTheme(idealSpells, typeShare);
  const recommendedPairs = pairUp(
    idealSpells.filter(isFree),
    recommendations.filter((c) => isSpell(c) && isOwned(c) && isFree(c)),
    (ideal, other) => similarity(ideal.card, other.card, theme) + 1.5 * other.inclusion,
    MIN_SIMILARITY,
  );
  for (const other of recommendedPairs.values()) add(other, "edhrec");
  const openSpells = idealSpells.filter((c) => isFree(c) && !recommendedPairs.has(c));

  const openLands = idealLands.filter(isFree);
  for (const land of recommendations.filter((c) => isLandCard(c) && isOwned(c) && isFree(c))) {
    // The least played of the missing lands gives way
    if (openLands.pop()) add(land, "edhrec");
  }

  // --- 3. Slots: the best owned card, whatever EDHREC says about it
  const spares = [...owned.keys()].flatMap((key) => {
    const card = find(key);
    return card && !used.has(key) && isPlayable(card) && !isBasicLand(card)
      ? [toCandidate(card)]
      : [];
  });
  const slots: DeckSlot[] = [];
  const addSlot = ({ card, inclusion }: Candidate, substitute: DeckSlot["owned"]) => {
    slots.push({
      ideal: { name: card.name, scryfallId: card.id, inclusion },
      owned: substitute,
      pick: "fill",
    });
  };
  const useSpare = ({ card }: Candidate, match: "good" | "filler"): DeckSlot["owned"] => {
    used.add(cardKey(card.name));
    const scryfallId = owned.get(cardKey(card.name))?.scryfallId || card.id;
    return { name: card.name, scryfallId, match };
  };
  const sparePairs = pairUp(
    openSpells,
    spares.filter(isSpell),
    (ideal, other) =>
      similarity(ideal.card, other.card, theme) -
      Math.log10(Math.min(other.card.rank, UNRANKED)) / 4,
  );
  for (const ideal of openSpells) {
    const other = sparePairs.get(ideal);
    const isGood = other && isGoodSubstitute(ideal.card, other.card, theme);
    addSlot(ideal, other && useSpare(other, isGood ? "good" : "filler"));
  }

  // Lands that give several colors, the untapped ones first. A deck with too many
  // tapped lands is slow, so then a basic is better.
  const colorsOf = ({ card }: Candidate) => card.produces.filter((c) => identity.has(c)).length;
  const tappedLimit = Math.min(12, 3 * identity.size);
  const spareLands = spares
    .filter((c) => isLandCard(c) && colorsOf(c) > 1)
    .sort(
      (a, b) =>
        Number(a.card.entersTapped) - Number(b.card.entersTapped) ||
        colorsOf(b) - colorsOf(a) ||
        a.card.rank - b.card.rank,
    );
  let tapped = cards.filter((c) => find(c.name)?.entersTapped).length;
  const basicSlots: Candidate[] = [];
  for (const ideal of openLands) {
    const land = spareLands.find(
      (c) => isFree(c) && (!c.card.entersTapped || tapped < tappedLimit),
    );
    if (land) {
      if (land.card.entersTapped) tapped += 1;
      addSlot(ideal, useSpare(land, "good"));
    } else basicSlots.push(ideal);
  }

  // --- 4. Basic lands
  const basics = basicsDealer(
    request.colors,
    [...kept, ...cards, ...slots.flatMap((s) => s.owned ?? [])].flatMap((c) => find(c.name) ?? []),
    averageDeck ?? [],
    ownedCopies,
    find,
  );
  for (const ideal of basicSlots) {
    const name = basics.deal();
    addSlot(ideal, { name, scryfallId: find(name)?.id, match: "basic" });
  }
  const dealt = new Map<string, number>();
  for (let i = countIdeal(idealLands); i < landBudget; i++) {
    const name = basics.deal();
    dealt.set(name, (dealt.get(name) ?? 0) + 1);
  }
  for (const [name, quantity] of dealt) {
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

  // Commanders with very few decks don't have enough recommendations
  const missing = DECK_SIZE - countCopies(kept) - countCopies(cards) - slots.length;
  const popular = spares
    .filter((c) => isSpell(c) && isFree(c))
    .sort((a, b) => a.card.rank - b.card.rank);
  for (const spare of popular.slice(0, Math.max(0, missing))) add(spare, "filler");

  slots.sort((a, b) => benefit(b) - benefit(a));
  return { cards: [...kept, ...cards], slots };
}

const countCopies = (cards: DeckCard[]) => cards.reduce((n, c) => n + (c.quantity ?? 1), 0);
const countIdeal = (cards: Candidate[]) => cards.reduce((n, c) => n + c.copies, 0);

// How much a deck gains from buying the card of a slot: a lot when the card is played
// often and the user has nothing like it
function benefit({ ideal, owned }: DeckSlot): number {
  const need = { good: 0.3, basic: 0.5, filler: 1 };
  return ideal.inclusion * (owned ? need[owned.match] : 1);
}

// Takes `amount` cards, from `first` and then from `more`, the most played ones.
function pick(
  first: Candidate[],
  more: Candidate[],
  amount: number,
  limits?: Record<string, number>,
): Candidate[] {
  const byInclusion = (a: Candidate, b: Candidate) => b.inclusion - a.inclusion;
  const picked: Candidate[] = [];
  const names = new Set<string>();
  let left = amount;
  const take = (candidate: Candidate) => {
    if (left < 1 || names.has(candidate.card.name)) return;
    const copies = Math.min(candidate.copies, left);
    names.add(candidate.card.name);
    picked.push({ ...candidate, copies });
    left -= copies;
  };
  for (const candidate of [...first].sort(byInclusion)) take(candidate);

  const counts: Record<string, number> = {};
  // The second round ignores the limits, in case they leave the deck short
  for (const useLimits of limits ? [true, false] : [false]) {
    for (const candidate of more) {
      const type = typeGroup(candidate.card.type);
      if (useLimits && (counts[type] ?? 0) >= (limits?.[type] ?? 0)) continue;
      counts[type] = (counts[type] ?? 0) + 1;
      take(candidate);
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

// Gives a different card to each ideal one, starting from the pair with the best score
function pairUp(
  ideals: Candidate[],
  others: Candidate[],
  score: (ideal: Candidate, other: Candidate) => number,
  minimum = Number.NEGATIVE_INFINITY,
): Map<Candidate, Candidate> {
  const scores = new Map(ideals.map((ideal) => [ideal, others.map((o) => score(ideal, o))]));
  const taken = new Set<number>();
  const findBest = (ideal: Candidate) => {
    let index = -1;
    let best = minimum;
    scores.get(ideal)?.forEach((value, i) => {
      if (value > best && !taken.has(i)) [index, best] = [i, value];
    });
    return { index, best };
  };
  const open = new Map(ideals.map((ideal) => [ideal, findBest(ideal)]));
  const pairs = new Map<Candidate, Candidate>();
  while (open.size) {
    const [ideal, { index }] = [...open].reduce((a, b) => (b[1].best > a[1].best ? b : a));
    const other = others[index];
    open.delete(ideal);
    // The best of all has nothing left, so neither do the others
    if (!other) break;
    pairs.set(ideal, other);
    taken.add(index);
    for (const [rest, best] of open) if (best.index === index) open.set(rest, findBest(rest));
  }
  return pairs;
}

// What the deck is about, as far as the type lines tell: "Vampire", "Artifact", "Aura",
// with how much each word matters. The rarer among all cards, the more: a Dragon is
// worth more to a deck of Dragons than an artifact to one of artifacts.
function findTheme(ideal: Candidate[], typeShare: BuildRequest["typeShare"]): Theme {
  const counts = new Map<string, number>();
  for (const { card } of ideal) {
    for (const word of typeWords(card)) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const theme: Theme = new Map();
  for (const [word, n] of counts) {
    const lift = n / ideal.length / typeShare(word);
    if (n >= THEME_CARDS && lift >= THEME_LIFT) theme.set(word, Math.min(1, Math.log10(lift)));
  }
  return theme;
}

const manaGap = (a: Card, b: Card) => {
  const cost = (card: Card) => card.manaValue + (card.hasX ? TYPICAL_X : 0);
  return Math.abs(cost(a) - cost(b));
};

function similarity(ideal: Card, other: Card, theme: Theme): number {
  let score = 0.5;
  if (ideal.roles.length) {
    score = ideal.roles.filter((r) => other.roles.includes(r)).length / ideal.roles.length;
  }
  if (typeGroup(ideal.type) === typeGroup(other.type)) score += 0.5;
  const idealWords = typeWords(ideal);
  // A card on theme is welcome in any slot, even more where it replaces another one
  for (const word of typeWords(other)) {
    score += (theme.get(word) ?? 0) * (idealWords.includes(word) ? 1 : 0.5);
  }
  return score - 0.1 * manaGap(ideal, other);
}

// The label the user sees: same job for a similar cost or, for cards without a job of
// their own, same theme
function isGoodSubstitute(ideal: Card, other: Card, theme: Theme): boolean {
  if (manaGap(ideal, other) > MAX_MANA_GAP) return false;
  if (ideal.roles.length) return ideal.roles.some((r) => other.roles.includes(r));
  const words = typeWords(other);
  return typeWords(ideal).some((word) => theme.has(word) && words.includes(word));
}

// Deals basic lands one at a time, each time in the color that the cards of the deck
// need the most compared with the lands that already give it.
function basicsDealer(
  colors: string[],
  deck: Card[],
  averageDeck: AverageCard[],
  ownedCopies: (card: Card) => number,
  find: BuildRequest["find"],
) {
  const plays = (name: string) => averageDeck.some((c) => c.name === name);
  const all = colors.length && !plays("Wastes") ? colors : [...colors, "C"];
  const spells = deck.filter((card) => !isLand(card));
  const need = (color: string) =>
    spells.filter((c) => (color === "C" ? c.needsColorless : c.colors.includes(color))).length;
  // No color is forgotten, not even when the collection has almost nothing of it
  const least = spells.length / 10;
  const needs = new Map(all.map((color) => [color, Math.max(need(color), least)]));
  const sources = new Map(
    all.map((color) => [color, deck.filter((c) => isLand(c) && c.produces.includes(color)).length]),
  );
  // Snow lands only where the average deck plays them, and only the owned ones
  const snow = new Map<string, number>();
  for (const color of all) {
    const card = find(`Snow-Covered ${BASIC_BY_COLOR[color]}`);
    if (card && plays(card.name)) snow.set(color, ownedCopies(card));
  }
  return {
    deal(): string {
      const urgency = (color: string) => (needs.get(color) ?? 0) / ((sources.get(color) ?? 0) + 1);
      const color = all.reduce((a, b) => (urgency(b) > urgency(a) ? b : a));
      sources.set(color, (sources.get(color) ?? 0) + 1);
      const snowLeft = snow.get(color) ?? 0;
      snow.set(color, snowLeft - 1);
      return `${snowLeft > 0 ? "Snow-Covered " : ""}${BASIC_BY_COLOR[color]}`;
    },
  };
}
