// Reads a collection from the CSV of any app or from a plain list of cards. No
// requests here: cards without a Scryfall ID get it later, on the pages that need it.

import Papa from "papaparse";
import { cardKey } from "~/utils/slug";
import type { CollectionCard, CollectionEntry } from "~~/shared/types";

interface ParsedCollection {
  cards: CollectionCard[];
  // What isn't a card we can read, to show to the user
  notFound: string[];
}

// How ManaBox, Moxfield, Archidekt, Deckbox, Dragon Shield and TCGplayer call the same
// columns. The first name found wins.
const COLUMNS = {
  name: ["simple name", "card name", "name"],
  quantity: ["quantity", "count", "qty", "amount"],
  scryfallId: ["scryfall id"],
  setCode: ["set code", "edition code", "edition", "set"],
  setName: ["set name", "edition name"],
  collectorNumber: ["collector number", "card number"],
  foil: ["foil", "printing", "finish"],
  rarity: ["rarity"],
  condition: ["condition"],
  language: ["language"],
  binderName: ["binder name", "folder name"],
};
// Some apps write the name of the set where others write its code
const SET_CODE = /^[a-z0-9]{2,6}$/i;

export function parseCollection(text: string): ParsedCollection {
  // Dragon Shield starts with a line for Excel
  const input = text.trim().replace(/^"?sep=.*\r?\n/i, "");
  return parseCsv(input) ?? parseList(input);
}

// Same cards added together. Printings stay apart when they are known.
export function mergeCards(cards: CollectionCard[]): CollectionCard[] {
  const merged = new Map<string, CollectionCard>();
  for (const card of cards) {
    const { setCode, collectorNumber } = card.copies[0] ?? {};
    const key =
      setCode && collectorNumber
        ? `${setCode}/${collectorNumber}`.toLowerCase()
        : cardKey(card.name);
    const same = merged.get(key);
    merged.set(key, {
      name: same?.name ?? card.name,
      scryfallId: same?.scryfallId || card.scryfallId,
      quantity: (same?.quantity ?? 0) + card.quantity,
      copies: [...(same?.copies ?? []), ...card.copies],
    });
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function toCard(
  entry: Partial<CollectionEntry> & Pick<CollectionEntry, "name" | "quantity">,
): CollectionCard {
  const copy: CollectionEntry = {
    scryfallId: "",
    setCode: "",
    setName: "",
    collectorNumber: "",
    foil: "",
    rarity: "",
    condition: "",
    language: "",
    binderName: "",
    ...entry,
  };
  const { name, scryfallId, quantity } = copy;
  return { name, scryfallId, quantity, copies: [copy] };
}

// Null when the text has no header with at least a name and a quantity or an ID
function parseCsv(text: string): ParsedCollection | null {
  const { data, meta } = Papa.parse<Record<string, string>>(text, {
    header: true,
    skipEmptyLines: true,
    transformHeader: (header) => header.trim().toLowerCase(),
  });
  const columnOf = (key: keyof typeof COLUMNS) =>
    COLUMNS[key].find((name) => meta.fields?.includes(name));
  if (!columnOf("name") || !(columnOf("quantity") || columnOf("scryfallId"))) return null;

  const cards: CollectionCard[] = [];
  const notFound: string[] = [];
  for (const row of data) {
    const get = (key: keyof typeof COLUMNS) => (row[columnOf(key) ?? ""] ?? "").trim();
    const name = get("name");
    if (!name) continue;
    const quantity = columnOf("quantity") ? Number.parseInt(get("quantity"), 10) : 1;
    if (!(quantity > 0)) {
      notFound.push(name);
      continue;
    }
    const isCode = SET_CODE.test(get("setCode"));
    cards.push(
      toCard({
        name,
        quantity,
        scryfallId: get("scryfallId"),
        setCode: isCode ? get("setCode") : "",
        setName: get("setName") || (isCode ? "" : get("setCode")),
        collectorNumber: get("collectorNumber"),
        foil: get("foil"),
        rarity: get("rarity"),
        condition: get("condition"),
        language: get("language"),
        binderName: get("binderName"),
      }),
    );
  }
  return { cards: mergeCards(cards), notFound };
}

// Lines that name a part of the list instead of a card: "Deck", "SIDEBOARD:", "Lands (36)"
const HEADER =
  /^(commanders?|deck|main(board|deck)?|companions?|side(board)?|sb|maybeboard|considering|about|creatures?|instants?|sorcer(y|ies)|artifacts?|enchantments?|planeswalkers?|battles?|lands?|tokens?)\s*(\(\d+\))?\s*:?$/i;
// What sites write after the name: "(CMR) 472", "*F*", "[Ramp]", "^Have,#37d67a^", "#tag"
const EXTRAS = /\s+(\([a-z0-9]{2,6}\)(\s+\S+)?|\*[a-z*]+\*|\[[^\]]*\]|\^[^^]*\^|#\S+)$/i;

function parseList(text: string): ParsedCollection {
  const cards: CollectionCard[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim().replace(/^SB:\s*/i, "");
    if (!line || line.startsWith("//") || line.startsWith("#") || HEADER.test(line)) continue;
    while (EXTRAS.test(line)) line = line.replace(EXTRAS, "");
    // "4 Sol Ring", "4x Sol Ring", "Sol Ring x4", or one card without a number
    const [, before, after] = line.match(/^(\d+)\s*x?\s+(.+)$/i) ?? [];
    const [, start, end] = line.match(/^(.+?)\s+x(\d+)$/i) ?? [];
    const name = after ?? start ?? line;
    const quantity = Number.parseInt(before ?? end ?? "1", 10);
    if (quantity > 0) cards.push(toCard({ name, quantity }));
  }
  return { cards: mergeCards(cards), notFound: [] };
}
