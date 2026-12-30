import Papa from "papaparse";
import { defineStore } from "pinia";
import { parseDeckList } from "~/utils/deck-import";
import {
  fetchCommanderCatalog,
  resolveIdentifiers,
  type ScryfallIdentifier,
} from "~/utils/scryfall";
import { cardKey } from "~/utils/slug";
import { loadDoc, saveDoc } from "~/utils/storage";
import type { CollectionCard, CollectionEntry, ScryfallCard } from "~~/shared/types";

const COLLECTION_KEY = "collection:v1";

// Surfaced to the UI so pages that trigger the deferred Scryfall resolve
// (commander picker, deck builder) can show a "X / Y resolved" bar instead
// of a generic spinner. Set to null when no resolve is in flight.
export interface ResolveProgress {
  loaded: number;
  total: number;
}

// Maps and sets of cards by name use `cardKey(name)` as their key.
interface State {
  cards: CollectionCard[];
  scryfallByName: Map<string, ScryfallCard>;
  loading: boolean;
  error: string | null;
  resolveProgress: ResolveProgress | null;
}

export const useCollectionStore = defineStore("collection", {
  state: (): State => ({
    cards: [],
    scryfallByName: new Map(),
    loading: false,
    error: null,
    resolveProgress: null,
  }),

  getters: {
    count: (s) => s.cards.length,
    totalCopies: (s) => s.cards.reduce((n, c) => n + c.quantity, 0),
    nameSet(s): Set<string> {
      return new Set(s.cards.map((c) => cardKey(c.name)));
    },
    // One entry per card name: printings are added together, so `quantity` is
    // the total owned (basic lands usually come from many sets).
    ownedByName(s): Map<string, CollectionCard> {
      const m = new Map<string, CollectionCard>();
      for (const c of s.cards) {
        const key = cardKey(c.name);
        const same = m.get(key);
        m.set(key, {
          ...c,
          scryfallId: same?.scryfallId || c.scryfallId || (s.scryfallByName.get(key)?.id ?? ""),
          quantity: (same?.quantity ?? 0) + c.quantity,
          copies: [...(same?.copies ?? []), ...c.copies],
        });
      }
      return m;
    },
  },

  actions: {
    // Load the raw collection from IDB. No Scryfall traffic — pages that
    // need card metadata call `resolveCommanders` / `resolveNames` /
    // `resolveMissingIds` to fetch only what they actually display.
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
        this.scryfallByName = new Map();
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
      this.scryfallByName = new Map();
      return { imported: parsed.cards.length, notFound: parsed.notFound };
    },

    // Finds the Scryfall ID, and so the image, of cards imported without one:
    // Moxfield cards by their exact printing, plain-text cards by name. Resolves
    // to false when Scryfall didn't answer for some of them.
    async resolveMissingIds(cards: CollectionCard[]): Promise<boolean> {
      const pending = cards
        .filter((c) => !c.scryfallId)
        .map((card) => ({ card, identifier: printingOf(card) ?? { name: card.name } }));
      if (!pending.length) return true;
      const { data, failed } = await resolveIdentifiers(pending.map((p) => p.identifier));

      const idByKey = new Map<string, string>();
      for (const sc of data) {
        idByKey.set(cardKey(sc.name), sc.id);
        idByKey.set(`${sc.set}/${sc.collector_number}`, sc.id);
      }
      let mutated = false;
      for (const { card, identifier } of pending) {
        const id = idByKey.get(
          identifier.set ? `${identifier.set}/${identifier.collector_number}` : cardKey(card.name),
        );
        if (!id) continue;
        setScryfallId(card, id);
        mutated = true;
      }
      if (mutated) await saveDoc("collection", COLLECTION_KEY, this.cards);
      return !failed.length;
    },

    // Resolve a specific subset of cards by name against Scryfall. Used by
    // pages that only need a slice of the collection enriched (e.g. /build
    // resolves just the deck cards on mount) and by autofill when it needs
    // metadata for recommendation candidates. Dedupes against what's already in
    // `scryfallByName` so we don't re-fetch anything.
    async resolveNames(names: string[]) {
      const needed = new Map<string, string>();
      for (const name of names) {
        const key = cardKey(name);
        if (key && !this.scryfallByName.has(key)) needed.set(key, name);
      }
      if (!needed.size) return;
      try {
        const { data } = await resolveIdentifiers(
          Array.from(needed.values(), (name) => ({ name })),
          {
            onProgress: (loaded, total) => {
              this.resolveProgress = { loaded, total };
            },
          },
        );
        for (const sc of data) this.scryfallByName.set(cardKey(sc.name), sc);
      } finally {
        this.resolveProgress = null;
      }

      // Save the IDs found on plain-text cards. Moxfield cards are left to
      // `resolveMissingIds`, which finds the printing the user owns.
      let mutated = false;
      for (const card of this.cards) {
        if (card.scryfallId || printingOf(card)) continue;
        const sc = this.getScryfall(card.name);
        if (!sc) continue;
        setScryfallId(card, sc.id);
        mutated = true;
      }
      if (mutated) await saveDoc("collection", COLLECTION_KEY, this.cards);
    },

    // Intersect the user's collection with Scryfall's global commander
    // catalog to produce the commander picker list — without enriching the
    // entire collection. The catalog is shared across all users and cached
    // for 7 days, so the typical page load is a pure local Set intersection.
    //
    // Populates `scryfallByName` only for commander hits and patches any
    // missing `scryfallId` on the matching CollectionCards (so future
    // /build navigations for those decks have IDs for their image URLs).
    // `complete` is false when Scryfall sent only part of the catalog.
    async resolveCommanders(): Promise<{
      commanders: Array<CollectionCard & { scryfall: ScryfallCard }>;
      complete: boolean;
    }> {
      if (!this.cards.length) return { commanders: [], complete: true };
      const { cards: catalog, complete } = await fetchCommanderCatalog();

      const byName = new Map<string, ScryfallCard>();
      for (const c of catalog) {
        if (c.name) byName.set(cardKey(c.name), c);
      }

      // Dedupe by card: a user may own two printings of the
      // same legendary (e.g. a ManaBox CSV with one row per printing).
      // There's still only ONE commander to pick, so keep the first
      // CollectionCard we hit and merge total-copy quantities across the
      // rest so the UI can show "xN across N printings" if it ever wants.
      const byId = new Map<string, CollectionCard & { scryfall: ScryfallCard }>();
      let mutated = false;
      for (const card of this.cards) {
        const key = cardKey(card.name);
        const sc = byName.get(key);
        if (!sc) continue;
        this.scryfallByName.set(key, sc);
        if (!card.scryfallId && !printingOf(card)) {
          setScryfallId(card, sc.id);
          mutated = true;
        }
        const existing = byId.get(sc.id);
        if (existing) {
          // Keep the first printing's identity but roll up quantities so
          // the grid shows total owned count across printings.
          existing.quantity += card.quantity;
          existing.copies = [...existing.copies, ...card.copies];
        } else {
          byId.set(sc.id, { ...card, scryfallId: card.scryfallId || sc.id, scryfall: sc });
        }
      }
      if (mutated) {
        await saveDoc("collection", COLLECTION_KEY, this.cards);
      }
      const commanders = Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
      return { commanders, complete };
    },

    getScryfall(name: string): ScryfallCard | undefined {
      return this.scryfallByName.get(cardKey(name));
    },

    isOwned(name: string): boolean {
      return this.nameSet.has(cardKey(name));
    },

    // For EDHREC commander names, where "A // B" is a pair of partners and not
    // a double-faced card: both must be owned.
    isCommanderOwned(name: string): boolean {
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
