// The card data the app works with. scripts/build-cards.mjs makes it for every
// card that is legal in Commander; the app does the same for the few cards newer
// than that file, straight from Scryfall's answer.

export const CARD_ROLES = ["ramp", "draw", "removal", "wipe", "counterspell"] as const;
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
  // Has {X} in its cost, so it is played for more than its mana value
  hasX: boolean;
  // Only for lands: the colors they give (also "C"), and if they always enter tapped
  produces: string[];
  entersTapped: boolean;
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
  produced_mana?: string[];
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
  const [front] = raw.card_faces ?? [];
  const cost = raw.mana_cost ?? front?.mana_cost ?? "";
  const card: Card = {
    id: raw.id,
    name: raw.name,
    // Only the front face counts, as on EDHREC: "Instant // Land" is an instant
    type: /transform|modal_dfc/.test(raw.layout ?? "")
      ? frontFaceName(raw.type_line)
      : raw.type_line,
    // Scryfall adds the two halves of split cards and Rooms, but one is enough to play
    manaValue:
      raw.layout === "split"
        ? Math.min(...(raw.card_faces ?? []).map((face) => manaValueOf(face.mana_cost ?? "")))
        : (raw.cmc ?? 0),
    colors: raw.color_identity,
    needsColorless: cost.includes("{C}"),
    hasX: cost.includes("{X}"),
    entersTapped: false,
    produces: [],
    roles,
    rank: raw.edhrec_rank ?? UNRANKED,
  };
  if (card.type.includes("Land")) Object.assign(card, readLand(raw));
  if (canBeCommander(raw)) card.commanderRank = UNRANKED;
  if (raw.legalities.commander !== "legal") card.notLegal = true;
  return card;
}

function manaValueOf(cost: string): number {
  return Array.from(cost.matchAll(/\{([^}]+)\}/g), ([, symbol = ""]) =>
    symbol === "X" ? 0 : Number.parseInt(symbol, 10) || 1,
  ).reduce((sum, n) => sum + n, 0);
}

const BASIC_TYPES = { Plains: "W", Island: "U", Swamp: "B", Mountain: "R", Forest: "G" };

// Which colors a land gives, also by searching for another land, and whether it always
// enters tapped
function readLand(raw: ScryfallCard): Pick<Card, "produces" | "entersTapped"> {
  const text = raw.oracle_text ?? raw.card_faces?.[0]?.oracle_text ?? "";
  const [, searched = ""] =
    text.match(/search your library for (?:a|an|up to \w+) (.*?) cards?/i) ?? [];
  const types = Object.entries(BASIC_TYPES);
  const named = types.filter(([type]) => searched.includes(type));
  const found = named.length || !/basic land/i.test(searched) ? named : types;
  return {
    produces: [...new Set([...(raw.produced_mana ?? []), ...found.map(([, color]) => color)])],
    entersTapped:
      /(enters(?: the battlefield)?|onto the battlefield) tapped/.test(text) &&
      !/unless|you may pay|you may reveal/.test(text),
  };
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
  flags: number,
  roles: number,
  rank: number,
  commanderRank?: number,
];

const FLAGS = ["needsColorless", "hasX", "entersTapped"] as const;
const MANA = ["W", "U", "B", "R", "G", "C"];

// One bit for each thing of the list that is there
function toBits<T>(list: readonly T[], isThere: (item: T) => boolean): number {
  return list.reduce((bits, item, i) => bits | (isThere(item) ? 1 << i : 0), 0);
}
function fromBits<T>(list: readonly T[], bits: number): T[] {
  return list.filter((_, i) => bits & (1 << i));
}

export function toRow(card: Card): CardRow {
  const flags = toBits([...FLAGS, ...MANA], (flag) =>
    flag.length > 1 ? card[flag as (typeof FLAGS)[number]] : card.produces.includes(flag),
  );
  const row: CardRow = [
    card.name,
    card.id,
    card.manaValue,
    card.type,
    card.colors.join(""),
    flags,
    toBits(CARD_ROLES, (role) => card.roles.includes(role)),
    card.rank,
  ];
  if (card.commanderRank !== undefined) row.push(card.commanderRank);
  return row;
}

export function fromRow(row: CardRow): Card {
  const [name, id, manaValue, type, colors, flags, roles, rank, commanderRank] = row;
  const [needsColorless = false, hasX = false, entersTapped = false] = FLAGS.map(
    (_, i) => (flags & (1 << i)) > 0,
  );
  return {
    id,
    name,
    type,
    manaValue,
    colors: [...colors],
    needsColorless,
    hasX,
    entersTapped,
    produces: fromBits(MANA, flags >> FLAGS.length),
    roles: fromBits(CARD_ROLES, roles),
    rank,
    commanderRank,
  };
}
