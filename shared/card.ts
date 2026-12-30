// The card data the app works with. scripts/build-cards.mjs makes it for every
// card that is legal in Commander; the app does the same for the few cards newer
// than that file, straight from Scryfall's answer.

export const CARD_ROLES = ["ramp", "draw", "removal", "wipe"] as const;
export type CardRole = (typeof CARD_ROLES)[number];

export interface Card {
  id: string;
  name: string;
  type: string;
  manaValue: number;
  // Color identity
  colors: string[];
  // Has {C} in its cost, which most decks can't pay
  needsColorless: boolean;
  roles: CardRole[];
  // EDHREC popularity: 1 is the most played card
  rank: number;
  // Only on cards that can be your commander. 1 is the most popular one
  commanderRank?: number;
  // Banned cards, tokens and cards not released yet. They are never in the card file.
  notLegal?: true;
}

// Sorts after every real rank
export const UNRANKED = 1_000_000;

export interface ScryfallCard {
  id: string;
  oracle_id?: string;
  name: string;
  layout?: string;
  mana_cost?: string;
  cmc?: number;
  type_line: string;
  oracle_text?: string;
  power?: string;
  color_identity: string[];
  card_faces?: Array<{
    mana_cost?: string;
    type_line?: string;
    oracle_text?: string;
    power?: string;
  }>;
  legalities: Record<string, string>;
  set: string;
  collector_number: string;
  edhrec_rank?: number;
  prices?: { eur: string | null; usd: string | null };
}

export function frontFaceName(name: string): string {
  return name.split(" // ", 1)[0] ?? name;
}

export function toCard(raw: ScryfallCard, roles: CardRole[] = []): Card {
  const card: Card = {
    id: raw.id,
    name: raw.name,
    // Cards that transform start on the front face, so only that one counts.
    // Modal cards such as "Instant // Land" can be played as either face and count
    // as lands, where EDHREC lists them too.
    type: raw.layout === "transform" ? frontFaceName(raw.type_line) : raw.type_line,
    manaValue: raw.cmc ?? 0,
    colors: raw.color_identity,
    needsColorless: (raw.mana_cost ?? raw.card_faces?.[0]?.mana_cost ?? "").includes("{C}"),
    roles,
    rank: raw.edhrec_rank ?? UNRANKED,
  };
  if (canBeCommander(raw)) card.commanderRank = UNRANKED;
  if (raw.legalities.commander !== "legal") card.notLegal = true;
  return card;
}

// Scryfall's `is:commander` without the cards that aren't legal, and without the
// Backgrounds, which only work next to another commander.
function canBeCommander(raw: ScryfallCard): boolean {
  if (raw.legalities.commander !== "legal") return false;
  const front = raw.card_faces?.[0];
  const text = raw.oracle_text ?? front?.oracle_text ?? "";
  if (text.includes("can be your commander")) return true;
  const type = frontFaceName(raw.type_line);
  if (!type.includes("Legendary")) return false;
  if (type.includes("Creature")) return true;
  // Grist is a creature everywhere except on the battlefield
  if (/isn't on the battlefield, it's a .*creature/.test(text)) return true;
  // Vehicles and spacecraft count when they have power and toughness
  return /Vehicle|Spacecraft/.test(type) && (raw.power ?? front?.power) !== undefined;
}

// --- File format -----------------------------------------------------------
// One array per card instead of an object: the file is a third of the size.

type CardRow = [
  name: string,
  id: string,
  manaValue: number,
  type: string,
  colors: string,
  needsColorless: 0 | 1,
  roles: number,
  rank: number,
  commanderRank?: number,
];

export function toRow(card: Card): CardRow {
  const roles = CARD_ROLES.reduce((bits, r, i) => bits | (card.roles.includes(r) ? 1 << i : 0), 0);
  const row: CardRow = [
    card.name,
    card.id,
    card.manaValue,
    card.type,
    card.colors.join(""),
    card.needsColorless ? 1 : 0,
    roles,
    card.rank,
  ];
  if (card.commanderRank !== undefined) row.push(card.commanderRank);
  return row;
}

export function fromRow(row: CardRow): Card {
  const [name, id, manaValue, type, colors, needsColorless, roles, rank, commanderRank] = row;
  return {
    id,
    name,
    type,
    manaValue,
    colors: [...colors],
    needsColorless: needsColorless === 1,
    roles: CARD_ROLES.filter((_, i) => roles & (1 << i)),
    rank,
    commanderRank,
  };
}
