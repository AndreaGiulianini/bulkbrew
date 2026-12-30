import { defineStore } from "pinia";
import { markRaw } from "vue";
import cardsUrl from "~/assets/cards.json?url";
import { typeWords } from "~/utils/card-types";
import { fetchCards } from "~/utils/scryfall";
import { cardKey } from "~/utils/slug";
import { type Card, fromRow, toCard } from "~~/shared/card";

interface State {
  // Every card legal in Commander by `cardKey(name)`, from the file made at build
  // time. Not reactive inside: it holds 30 000 cards and is replaced as a whole.
  byName: Map<string, Card>;
}

let fileLoad: Promise<void> | null = null;
// Names already asked to Scryfall, so that a typo isn't looked up on every page
const asked = new Set<string>();

export const useCardsStore = defineStore("cards", {
  state: (): State => ({ byName: markRaw(new Map()) }),

  getters: {
    find:
      (s) =>
      (name: string): Card | undefined =>
        s.byName.get(cardKey(name)),

    // How common a word is in the type lines of all cards, from 0 to 1
    typeShare(s): (word: string) => number {
      const counts = new Map<string, number>();
      for (const card of s.byName.values()) {
        for (const word of typeWords(card)) counts.set(word, (counts.get(word) ?? 0) + 1);
      }
      return (word) => (counts.get(word) ?? 0) / s.byName.size;
    },

    // Every card that can be your commander, the most popular first
    commanders: (s): Card[] =>
      Array.from(s.byName.values())
        .filter((c) => c.commanderRank !== undefined)
        .sort(
          (a, b) =>
            (a.commanderRank ?? 0) - (b.commanderRank ?? 0) ||
            a.rank - b.rank ||
            a.name.localeCompare(b.name),
        ),
  },

  actions: {
    // Loads the file, then asks Scryfall for the given names that aren't in it:
    // cards released after the last deploy. Without an answer they stay unknown.
    async load(names: string[] = []) {
      fileLoad ??= this.loadFile().catch((err) => {
        fileLoad = null;
        throw err;
      });
      await fileLoad;

      const missing = new Map<string, string>();
      for (const name of names) {
        const key = cardKey(name);
        if (key && !this.byName.has(key) && !asked.has(key)) missing.set(key, name);
      }
      if (!missing.size) return;
      const { data, failed } = await fetchCards(Array.from(missing.values(), (name) => ({ name })));
      const unanswered = new Set(failed.map((f) => cardKey(f.name ?? "")));
      for (const key of missing.keys()) if (!unanswered.has(key)) asked.add(key);
      if (!data.length) return;
      this.byName = markRaw(
        new Map([
          ...data.map((raw): [string, Card] => [cardKey(raw.name), toCard(raw)]),
          // Last, so that a token never takes the place of the card with the same name
          ...this.byName,
        ]),
      );
    },

    // The names that neither the card file nor Scryfall know, such as typos. Empty
    // when they can't be checked.
    async findUnknown(names: string[]): Promise<string[]> {
      try {
        await this.load(names);
      } catch {
        return [];
      }
      return names.filter((name) => asked.has(cardKey(name)) && !this.find(name));
    },

    async loadFile() {
      const rows = await $fetch<Parameters<typeof fromRow>[0][]>(cardsUrl);
      this.byName = markRaw(
        new Map(
          rows.map((row): [string, Card] => {
            const card = fromRow(row);
            return [cardKey(card.name), card];
          }),
        ),
      );
    },
  },
});
