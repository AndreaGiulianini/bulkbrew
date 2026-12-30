import { defineStore } from "pinia";
import { mergeCards, parseCollection } from "~/utils/collection-import";
import { fetchCards, type ScryfallIdentifier } from "~/utils/scryfall";
import { cardKey } from "~/utils/slug";
import { loadDoc, saveDoc } from "~/utils/storage";
import type { Card } from "~~/shared/card";
import type { CollectionCard } from "~~/shared/types";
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
      return useCardsStore().commanders.filter((c) => this.nameSet.has(cardKey(c.name)));
    },
    // Names of the owned cards that no deck can use, among the ones looked up so far
    notLegal(s): string[] {
      const cards = useCardsStore();
      return s.cards.filter((c) => cards.find(c.name)?.notLegal).map((c) => c.name);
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

    // Adds a list to the collection or puts it in its place. The cards of a plain list
    // have only a name, so the ones that nobody knows are left out. Returns what was
    // left out.
    async importFromText(text: string, mode: "add" | "replace"): Promise<string[]> {
      const { cards, notFound } = parseCollection(text);
      const cardData = useCardsStore();
      const named = cards.filter((c) => !c.scryfallId && !printingOf(c));
      const unknown = new Set(await cardData.findUnknown(named.map((c) => c.name)));
      const known = cards.filter((c) => !unknown.has(c.name));
      if (!known.length) {
        throw new Error("No Magic cards found in this list. Your collection didn't change.");
      }
      for (const card of known) {
        if (named.includes(card)) card.name = cardData.find(card.name)?.name ?? card.name;
      }
      const collection = mode === "add" ? mergeCards([...this.cards, ...known]) : known;
      await saveDoc("collection", COLLECTION_KEY, collection);
      this.cards = collection;
      // Asks the browser not to delete the data when space runs low
      void navigator.storage?.persist?.();
      return [...notFound, ...unknown];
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
