import Papa from "papaparse";
import { defineStore } from "pinia";
import { parseDeckList } from "~/utils/deck-import";
import { fetchCards, type ScryfallIdentifier } from "~/utils/scryfall";
import { cardKey } from "~/utils/slug";
import { loadDoc, saveDoc } from "~/utils/storage";
import type { Card } from "~~/shared/card";
import type { CollectionCard, CollectionEntry } from "~~/shared/types";
import { useCardsStore } from "./cards";

const COLLECTION_KEY = "collection:v1";

interface State {
  cards: CollectionCard[];
  loading: boolean;
  error: string | null;
}

export const useCollectionStore = defineStore("collection", {
  state: (): State => ({
    cards: [],
    loading: false,
    error: null,
  }),

  getters: {
    count: (s) => s.cards.length,
    totalCopies: (s) => s.cards.reduce((n, c) => n + c.quantity, 0),
    nameSet(s): Set<string> {
      return new Set(s.cards.map((c) => cardKey(c.name)));
    },
    // The owned cards that can be your commander, the most popular first. Empty
    // until the card file is loaded.
    commanders(): Card[] {
      return useCardsStore()
        .commanders.filter((c) => this.nameSet.has(cardKey(c.name)))
        .map((c) => ({ ...c, id: this.ownedByName.get(cardKey(c.name))?.scryfallId || c.id }));
    },
    // One entry per card name: printings are added together, so `quantity` is
    // the total owned (basic lands usually come from many sets).
    ownedByName(s): Map<string, CollectionCard> {
      const cards = useCardsStore();
      const m = new Map<string, CollectionCard>();
      for (const c of s.cards) {
        const key = cardKey(c.name);
        const same = m.get(key);
        m.set(key, {
          ...c,
          scryfallId: same?.scryfallId || c.scryfallId || (cards.find(key)?.id ?? ""),
          quantity: (same?.quantity ?? 0) + c.quantity,
          copies: [...(same?.copies ?? []), ...c.copies],
        });
      }
      return m;
    },
  },

  actions: {
    // Only what the user imported. Card data comes from the cards store.
    async load() {
      if (this.cards.length) return;
      await this.reload();
    },

    async reload() {
      this.loading = true;
      this.error = null;
      try {
        const stored = await loadDoc<CollectionCard[]>("collection", COLLECTION_KEY);
        this.cards = stored ?? [];
      } catch (err) {
        this.error = err instanceof Error ? err.message : String(err);
      } finally {
        this.loading = false;
      }
    },

    async upload(file: File) {
      const text = await file.text();
      await this.importFromText(text, file.name);
    },

    // Dispatches across three import formats:
    //   1. ManaBox CSV — detected by a "Scryfall ID" column; carries IDs
    //      directly, no Scryfall lookup needed for the import itself.
    //   2. Moxfield collection CSV — detected by Count/Name/Edition/Collector
    //      Number columns; resolved via {set, collector_number} for exact
    //      printing match.
    //   3. Plain deck-list text — "1 Sol Ring" style; resolved via name.
    // Import is deliberately fast: no Scryfall calls during parse. All three
    // paths (ManaBox / Moxfield / plain text) just structure rows locally and
    // persist. Scryfall resolution happens lazily, on the pages that need it.
    // This decouples "user uploaded a file" from "we're waiting on an API"
    // and lets a 1 000-card import finish in milliseconds instead of seconds.
    async importFromText(
      text: string,
      _filename = "imported-collection.csv",
    ): Promise<{ imported: number; notFound: string[] }> {
      if (!text.trim()) {
        throw new Error("The import is empty. Paste a card list or upload a CSV.");
      }
      const firstLineLower = (text.split(/\r?\n/, 1)[0] ?? "").toLowerCase();
      const isManaBox = /\bname\b/.test(firstLineLower) && /\bscryfall\s*id\b/.test(firstLineLower);
      const isMoxfield =
        !isManaBox &&
        /\bcount\b/.test(firstLineLower) &&
        /\bname\b/.test(firstLineLower) &&
        /\bedition\b/.test(firstLineLower) &&
        /\bcollector number\b/.test(firstLineLower);

      const parsed: ParsedCollection = isManaBox
        ? parseManaBoxCsv(text)
        : isMoxfield
          ? parseMoxfieldCsv(text)
          : resolveDeckText(text);

      if (!parsed.cards.length) {
        throw new Error(
          `No cards could be matched from the input (${parsed.notFound.length} row${parsed.notFound.length === 1 ? "" : "s"} skipped).`,
        );
      }

      await saveDoc("collection", COLLECTION_KEY, parsed.cards);
      this.cards = parsed.cards;
      return { imported: parsed.cards.length, notFound: parsed.notFound };
    },

    // Finds the Scryfall ID, and so the image, of cards imported without one:
    // plain-text cards by name in the card file, Moxfield cards by asking Scryfall
    // for their exact printing. Resolves to false when an answer didn't arrive.
    async resolveMissingIds(cards: CollectionCard[]): Promise<boolean> {
      const pending = cards.filter((c) => !c.scryfallId);
      if (!pending.length) return true;
      const cardData = useCardsStore();
      try {
        await cardData.load(pending.filter((c) => !printingOf(c)).map((c) => c.name));
      } catch {
        return false;
      }
      const { data, failed } = await fetchCards(
        pending.map(printingOf).filter((printing) => printing !== null),
      );
      const idByPrinting = new Map(data.map((sc) => [`${sc.set}/${sc.collector_number}`, sc.id]));
      const unanswered = new Set(failed.map((f) => `${f.set}/${f.collector_number}`));

      let mutated = false;
      for (const card of pending) {
        const printing = printingOf(card);
        const key = printing && `${printing.set}/${printing.collector_number}`;
        if (key && unanswered.has(key)) continue;
        // A printing Scryfall doesn't know still gets the image of the card
        const id = (key && idByPrinting.get(key)) || cardData.find(card.name)?.id;
        if (!id) continue;
        setScryfallId(card, id);
        mutated = true;
      }
      if (mutated) await saveDoc("collection", COLLECTION_KEY, this.cards);
      return !failed.length;
    },

    isOwned(name: string): boolean {
      return this.nameSet.has(cardKey(name));
    },

    // For EDHREC commander names, where "A // B" is a pair of partners and not
    // a double-faced card: both must be owned.
    isCommanderOwned(name: string): boolean {
      // "A // B" is either one card with two faces or a pair of partners
      if (useCardsStore().find(name)?.name === name) return this.isOwned(name);
      return name.split(" // ").every((partner) => this.isOwned(partner));
    },

    getOwned(name: string): CollectionCard | undefined {
      return this.ownedByName.get(cardKey(name));
    },
  },
});

// --- Helpers ---------------------------------------------------------------

// Set and collector number, known only for cards imported from Moxfield (and
// from ManaBox, which already carry a Scryfall ID).
function printingOf(card: CollectionCard): ScryfallIdentifier | null {
  const { setCode, collectorNumber } = card.copies[0] ?? {};
  if (!setCode || !collectorNumber) return null;
  return { set: setCode.toLowerCase(), collector_number: collectorNumber };
}

function setScryfallId(card: CollectionCard, id: string) {
  card.scryfallId = id;
  for (const copy of card.copies) {
    if (!copy.scryfallId) copy.scryfallId = id;
  }
}

// Build a CollectionEntry with empty-string defaults for the many
// optional-but-always-present (typed `string`) metadata fields. Used by
// both the ManaBox CSV path (rich data) and the plain-text path
// (synthetic copy with most fields blank).
function makeEntry(
  partial: Partial<CollectionEntry> & Pick<CollectionEntry, "name" | "scryfallId" | "quantity">,
): CollectionEntry {
  return {
    setCode: "",
    setName: "",
    collectorNumber: "",
    foil: "",
    rarity: "",
    condition: "",
    language: "",
    binderName: "",
    ...partial,
  };
}

// ManaBox CSV → CollectionCard[] aggregated by Scryfall ID.
// No Scryfall fetch happens here: the IDs are in the CSV.
function parseManaBoxCsv(csv: string): ParsedCollection {
  const parsed = Papa.parse<Record<string, string>>(csv, {
    header: true,
    skipEmptyLines: true,
  });
  const byScryfall = new Map<string, CollectionCard>();
  const notFound: string[] = [];
  for (const row of parsed.data) {
    const scryfallId = row["Scryfall ID"];
    if (!scryfallId) {
      if (row.Name) notFound.push(row.Name);
      continue;
    }
    const entry = makeEntry({
      name: row.Name ?? "",
      scryfallId,
      quantity: Number.parseInt(row.Quantity ?? "0", 10) || 0,
      setCode: row["Set code"] ?? "",
      setName: row["Set name"] ?? "",
      collectorNumber: row["Collector number"] ?? "",
      foil: row.Foil ?? "",
      rarity: row.Rarity ?? "",
      condition: row.Condition ?? "",
      language: row.Language ?? "",
      binderName: row["Binder Name"] ?? "",
    });
    const existing = byScryfall.get(scryfallId);
    if (existing) {
      existing.quantity += entry.quantity;
      existing.copies.push(entry);
    } else {
      byScryfall.set(scryfallId, {
        name: entry.name,
        scryfallId,
        quantity: entry.quantity,
        copies: [entry],
      });
    }
  }
  const cards = Array.from(byScryfall.values()).sort((a, b) => a.name.localeCompare(b.name));
  return { cards, notFound };
}

type ParsedCollection = {
  cards: CollectionCard[];
  notFound: string[];
};

// Moxfield collection CSV → CollectionCard[]. Purely local: we DON'T hit
// Scryfall here. Cards come back with `scryfallId: ""` and the set /
// collector number from the CSV stored on each copy; `resolveMissingIds`
// finds the ID later.
function parseMoxfieldCsv(csv: string): ParsedCollection {
  const parsed = Papa.parse<Record<string, string>>(csv, {
    header: true,
    skipEmptyLines: true,
  });

  // Aggregate by set+collector when both are present (unique per printing),
  // fall back to card name otherwise. Keeps "same printing, multiple rows"
  // merging correct without needing the canonical Scryfall ID yet.
  const byKey = new Map<string, CollectionCard>();
  const notFound: string[] = [];
  for (const row of parsed.data) {
    const name = (row.Name ?? "").trim();
    if (!name) continue;
    const edition = (row.Edition ?? "").trim().toLowerCase();
    const collector = (row["Collector Number"] ?? "").trim();
    const key = edition && collector ? `${edition}/${collector}` : `name:${cardKey(name)}`;
    const quantity = Number.parseInt(row.Count ?? "0", 10) || 0;
    if (quantity <= 0) {
      notFound.push(name);
      continue;
    }
    const entry = makeEntry({
      name,
      scryfallId: "",
      quantity,
      setCode: edition,
      collectorNumber: collector,
      foil: row.Foil ?? "",
      condition: row.Condition ?? "",
      language: row.Language ?? "",
    });
    const existing = byKey.get(key);
    if (existing) {
      existing.quantity += quantity;
      existing.copies.push(entry);
    } else {
      byKey.set(key, {
        name,
        scryfallId: "",
        quantity,
        copies: [entry],
      });
    }
  }

  if (!byKey.size) {
    throw new Error("Moxfield CSV is empty or has no recognizable rows.");
  }

  const cards = Array.from(byKey.values()).sort((a, b) => a.name.localeCompare(b.name));
  return { cards, notFound };
}

// Plain deck-list-style text ("1 Sol Ring" lines) → CollectionCard[].
// Local parse only: no Scryfall call. Cards come back with `scryfallId: ""`
// and no set/collector info (the text didn't carry any). They are resolved
// later by name.
//
// Known limitation: duplicate names are merged by summing quantities. Plain
// text never carried per-copy metadata (foil, condition, language), so the
// merged entry gets a single synthetic copy with empty strings for those.
function resolveDeckText(text: string): ParsedCollection {
  const parsed = parseDeckList(text);
  const entries = [...parsed.commanders, ...parsed.mainboard, ...parsed.sideboard];
  if (!entries.length) {
    throw new Error("No cards found in the provided text.");
  }

  const byName = new Map<string, { name: string; quantity: number }>();
  for (const e of entries) {
    const key = cardKey(e.name);
    const existing = byName.get(key);
    if (existing) existing.quantity += e.quantity;
    else byName.set(key, { name: e.name, quantity: e.quantity });
  }

  const cards: CollectionCard[] = [];
  for (const { name, quantity } of byName.values()) {
    cards.push({
      name,
      scryfallId: "",
      quantity,
      copies: [makeEntry({ name, scryfallId: "", quantity })],
    });
  }
  cards.sort((a, b) => a.name.localeCompare(b.name));
  return { cards, notFound: [] };
}
