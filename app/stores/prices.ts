import { defineStore } from "pinia";
import { fetchCards } from "~/utils/scryfall";
import { cardKey } from "~/utils/slug";

interface State {
  // Price by `cardKey(name)`, null when Scryfall has none. Kept only until the page
  // is closed: Scryfall says prices older than a day are dangerously stale.
  byName: Map<string, number | null>;
  pending: number;
}

// Names already asked, also when the answer hasn't arrived yet
const asked = new Set<string>();

// Scryfall has Cardmarket prices in euros and TCGplayer prices in dollars
const CURRENCY = typeof navigator !== "undefined" && navigator.language === "en-US" ? "USD" : "EUR";
const formatter = new Intl.NumberFormat("en", { style: "currency", currency: CURRENCY });

export const usePricesStore = defineStore("prices", {
  state: (): State => ({ byName: new Map(), pending: 0 }),

  getters: {
    loading: (s): boolean => s.pending > 0,
  },

  actions: {
    async load(names: string[]) {
      const missing = names.filter((name) => !asked.has(cardKey(name)));
      if (!missing.length) return;
      for (const name of missing) asked.add(cardKey(name));
      this.pending += 1;
      const { data, failed } = await fetchCards(missing.map((name) => ({ name })));
      this.pending -= 1;
      // Without an answer the next call can try again
      for (const { name = "" } of failed) asked.delete(cardKey(name));
      for (const card of data) {
        const price = CURRENCY === "USD" ? card.prices?.usd : card.prices?.eur;
        this.byName.set(cardKey(card.name), price ? Number(price) : null);
      }
    },

    get(name: string): number | null {
      return this.byName.get(cardKey(name)) ?? null;
    },

    format(price: number): string {
      return formatter.format(price);
    },

    // "€12.30", and how many cards have no price when there are some
    total(names: string[]): string {
      const prices = names.map((name) => this.get(name));
      const sum = prices.reduce<number>((n, price) => n + (price ?? 0), 0);
      const unknown = prices.filter((price) => price === null).length;
      if (unknown === names.length) return "prices unavailable";
      return `≈ ${formatter.format(sum)}${unknown ? ` + ${unknown} without a price` : ""}`;
    },
  },
});
