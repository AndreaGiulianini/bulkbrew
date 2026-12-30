import { defineStore } from "pinia";
import { BASIC_BY_COLOR, isBasicLand, isLand, typeGroup } from "~/utils/card-types";
import { buildDeck, DECK_SIZE, defaultRules } from "~/utils/deck-builder";
import { getAverageDeck, getCommanderPage } from "~/utils/edhrec";
import { cardKey, edhrecSlug } from "~/utils/slug";
import { type Card, type CardRole, frontFaceName } from "~~/shared/card";
import type {
  AverageCard,
  BuildRules,
  CategorizedRecs,
  DeckCard,
  DeckCardSource,
  DeckSession,
  DeckSlot,
  DeckStats,
  EdhrecCard,
  EdhrecPage,
  EnrichedRec,
  SlotPick,
} from "~~/shared/types";
import { useCardsStore } from "./cards";
import { useCollectionStore } from "./collection";
import { useSessionsStore } from "./sessions";

interface State {
  session: DeckSession | null;
  edhrec: EdhrecPage | null;
  averageDeck: AverageCard[] | null;
  // EDHREC didn't answer for it, so a new build has only the recommendations
  averageFailed: boolean;
  loadingRecs: boolean;
  error: string | null;
  showMissing: boolean;
}

const TYPE_ORDER = [
  "Commander",
  "Creatures",
  "Planeswalkers",
  "Instants",
  "Sorceries",
  "Artifacts",
  "Enchantments",
  "Battles",
  "Lands",
  "Other",
];

const BASIC_NAMES = new Set(Object.values(BASIC_BY_COLOR));
const LAND_CATEGORIES = new Set(["lands", "utilitylands"]);

const SLOT_GROUPS = [
  "Ramp",
  "Card draw",
  "Removal",
  "Counterspells",
  "Board wipes",
  "Creatures",
  "Other spells",
  "Lands",
];

function inclusionPct(card: { num_decks?: number; potential_decks?: number }) {
  if (!card.num_decks || !card.potential_decks) return 0;
  return card.num_decks / card.potential_decks;
}

// The card that is in the deck for a slot with its current pick, if there is one
function pickedCard(slot: DeckSlot): DeckCard | null {
  if (slot.pick === "buy") {
    const { name, scryfallId, inclusion } = slot.ideal;
    return { name, scryfallId, inclusion, category: "", fromCollection: false, source: "edhrec" };
  }
  if (!slot.owned) return null;
  const { name, scryfallId, match } = slot.owned;
  const source = { good: "substitute", filler: "filler", basic: "edhrec" } as const;
  return { name, scryfallId, category: "", fromCollection: true, source: source[match] };
}

// Without card data the type comes from what the deck itself says
function groupOf(card: DeckCard): string {
  if (card.category === "commander") return "Commander";
  const type = useCardsStore().find(card.name)?.type;
  if (type) return typeGroup(type);
  return BASIC_NAMES.has(card.name) || LAND_CATEGORIES.has(card.category) ? "Lands" : "Other";
}

function groupByType(cards: DeckCard[]) {
  const manaValue = (c: DeckCard) => useCardsStore().find(c.name)?.manaValue ?? 0;
  return TYPE_ORDER.map((group) => {
    const list = cards
      .filter((c) => groupOf(c) === group)
      .sort((a, b) => manaValue(a) - manaValue(b) || a.name.localeCompare(b.name));
    return { group, cards: list, count: countCards(list) };
  }).filter(({ count }) => count > 0);
}

// The job of a card, to group the slots. A card with several jobs counts for the
// rarest one.
function jobOf(card: Card | undefined): string {
  const type = typeGroup(card?.type);
  if (type === "Lands") return "Lands";
  if (card?.roles.includes("wipe")) return "Board wipes";
  if (card?.roles.includes("counterspell")) return "Counterspells";
  if (card?.roles.includes("removal")) return "Removal";
  if (card?.roles.includes("draw")) return "Card draw";
  if (card?.roles.includes("ramp")) return "Ramp";
  return type === "Creatures" ? "Creatures" : "Other spells";
}

const noRoles = (): Record<CardRole, number> => ({
  ramp: 0,
  draw: 0,
  removal: 0,
  wipe: 0,
  counterspell: 0,
});

function countCards(cards: DeckCard[]): number {
  return cards.reduce((n, c) => n + (c.quantity ?? 1), 0);
}

interface Recs {
  page: EdhrecPage;
  averageDeck: AverageCard[] | null;
  averageFailed: boolean;
}

async function fetchRecs(commanderName: string, slug?: string): Promise<Recs> {
  const edhrec = slug ?? edhrecSlug(frontFaceName(commanderName));
  let averageFailed = false;
  const [page, averageDeck] = await Promise.all([
    getCommanderPage(edhrec),
    // The recommendations are enough to build a deck
    getAverageDeck(edhrec).catch(() => {
      averageFailed = true;
      return null;
    }),
  ]);
  if (!page) throw new Error(`EDHREC has no page for "${commanderName}" yet.`);
  return { page, averageDeck, averageFailed };
}

function namesIn({ page, averageDeck }: Pick<Recs, "page" | "averageDeck">): string[] {
  const lists = page.container?.json_dict?.cardlists ?? [];
  return [...lists.flatMap((list) => list.cardviews), ...(averageDeck ?? [])].map((c) => c.name);
}

export const useDeckStore = defineStore("deck", {
  state: (): State => ({
    session: null,
    edhrec: null,
    averageDeck: null,
    averageFailed: false,
    loadingRecs: false,
    error: null,
    showMissing: true,
  }),

  getters: {
    // The whole deck: the fixed cards and what is picked for each slot. Basic lands
    // come from both, so they are added together.
    deckCards(s): DeckCard[] {
      const cards = new Map<string, DeckCard>();
      const picked = (s.session?.slots ?? []).map(pickedCard).filter((c) => c !== null);
      for (const card of [...(s.session?.cards ?? []), ...picked]) {
        const key = cardKey(card.name);
        const quantity = (cards.get(key)?.quantity ?? 0) + (card.quantity ?? 1);
        cards.set(key, { ...card, ...cards.get(key), quantity });
      }
      return [...cards.values()];
    },
    deckSize(): number {
      return countCards(this.deckCards);
    },
    deckNames(): Set<string> {
      return new Set(this.deckCards.map((c) => cardKey(c.name)));
    },
    sourceBreakdown(): Record<DeckCardSource, number> {
      const out = { commander: 0, edhrec: 0, substitute: 0, filler: 0, manual: 0 };
      for (const c of this.deckCards) out[c.source ?? "manual"] += c.quantity ?? 1;
      return out;
    },
    deckByType(): Array<{ group: string; cards: DeckCard[]; count: number }> {
      return groupByType(this.deckCards);
    },
    // Without the slots, which the page shows on their own
    fixedByType(s): Array<{ group: string; cards: DeckCard[]; count: number }> {
      return groupByType([...(s.session?.cards ?? [])]);
    },
    slotGroups(s): Array<{ label: string; slots: DeckSlot[] }> {
      const cards = useCardsStore();
      return SLOT_GROUPS.map((label) => ({
        label,
        slots: (s.session?.slots ?? []).filter((x) => jobOf(cards.find(x.ideal.name)) === label),
      })).filter(({ slots }) => slots.length > 0);
    },
    // Slots whose card is to buy, the most useful first
    slotsToBuy(s): DeckSlot[] {
      return (s.session?.slots ?? []).filter((slot) => slot.pick === "buy");
    },
    // Names of all the cards to buy: also the commander and the cards added by hand,
    // when they aren't in the collection
    shoppingList(s): string[] {
      const fixed = s.session?.slots ? s.session.cards.filter((c) => !c.fromCollection) : [];
      return [...fixed.map((c) => c.name), ...this.slotsToBuy.map((slot) => slot.ideal.name)];
    },
    // The basic lands of the commander's colors, and the snow ones that are in the deck
    basics(s): Array<{ name: string; quantity: number }> {
      const cards = useCardsStore();
      const colors = s.session?.colorIdentity.length ? s.session.colorIdentity : ["C"];
      const quantities = new Map(colors.map((c) => [BASIC_BY_COLOR[c] ?? "", 0]));
      for (const { name, quantity } of s.session?.cards ?? []) {
        if (BASIC_NAMES.has(name) || isBasicLand(cards.find(name))) {
          quantities.set(name, quantity ?? 1);
        }
      }
      return Array.from(quantities, ([name, quantity]) => ({ name, quantity }));
    },
    // Basic lands of the deck that aren't in the collection
    missingBasics(): Array<{ name: string; quantity: number }> {
      const collection = useCollectionStore();
      return this.deckCards.flatMap(({ name, quantity = 1 }) => {
        const missing = quantity - (collection.getOwned(name)?.quantity ?? 0);
        return BASIC_NAMES.has(name) && missing > 0 ? [{ name, quantity: missing }] : [];
      });
    },
    rules(s): BuildRules {
      return s.session?.rules ?? defaultRules(s.edhrec ?? { container: {} }, s.averageDeck);
    },
    // How many cards with each job the average deck plays
    roleTargets(s): Record<CardRole, number> | null {
      if (!s.averageDeck) return null;
      const cards = useCardsStore();
      const targets = noRoles();
      for (const { name } of s.averageDeck) {
        const card = cards.find(name);
        if (card && !isLand(card)) for (const role of card.roles) targets[role] += 1;
      }
      return targets;
    },
    stats(): DeckStats {
      const cards = useCardsStore();
      const stats: DeckStats = {
        total: this.deckSize,
        lands: 0,
        creatures: 0,
        instants: 0,
        sorceries: 0,
        artifacts: 0,
        enchantments: 0,
        planeswalkers: 0,
        battles: 0,
        other: 0,
        curve: [0, 0, 0, 0, 0, 0, 0, 0],
        landColors: { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 },
        avgCmc: 0,
        roles: noRoles(),
      };
      const deckColors = new Set([...(this.session?.colorIdentity ?? []), "C"]);
      let manaValues = 0;
      let spells = 0;
      for (const c of this.deckCards) {
        const quantity = c.quantity ?? 1;
        const card = cards.find(c.name);
        const group = typeGroup(card?.type ?? (groupOf(c) === "Lands" ? "Land" : undefined));
        stats[group.toLowerCase() as "lands" | "creatures" | "other"] += quantity;
        if (!card) continue;

        // Lands are excluded: "destroy target" on a utility land is still removal
        // technically, but EDH convention counts roles against the spellbook, not
        // the mana base.
        if (group !== "Lands") {
          const bucket = Math.min(7, Math.max(0, Math.floor(card.manaValue)));
          stats.curve[bucket] = (stats.curve[bucket] ?? 0) + quantity;
          manaValues += card.manaValue * quantity;
          spells += quantity;
          if (c.category !== "commander") for (const r of card.roles) stats.roles[r] += quantity;
        }
        for (const color of group === "Lands" ? card.produces : []) {
          if (deckColors.has(color)) stats.landColors[color as "W"] += quantity;
        }
      }
      stats.avgCmc = spells ? manaValues / spells : 0;
      return stats;
    },
    categories(state): CategorizedRecs[] {
      if (!state.edhrec) return [];
      const cards = useCardsStore();
      const collection = useCollectionStore();
      const colorId = new Set(state.session?.colorIdentity ?? []);
      const lists = state.edhrec.container?.json_dict?.cardlists ?? [];

      return lists.map((list) => {
        const owned: EnrichedRec[] = [];
        const missing: EnrichedRec[] = [];
        for (const cv of list.cardviews) {
          const card = cards.find(cv.name);
          if (card && !card.colors.every((c) => colorId.has(c))) continue;
          const ownedCard = collection.getOwned(cv.name);
          const enriched: EnrichedRec = {
            ...cv,
            owned: !!ownedCard,
            ownedQuantity: ownedCard?.quantity,
            ownedScryfallId: ownedCard?.scryfallId,
          };
          if (ownedCard) owned.push(enriched);
          else missing.push(enriched);
        }
        const topOwnedIncl = Math.max(0, ...owned.map((c) => inclusionPct(c)));
        for (const m of missing) {
          const incl = inclusionPct(m);
          if (incl > 0.6) m.buyAdvice = "staple";
          else if (incl > 0.4 && topOwnedIncl < 0.15) m.buyAdvice = "high-synergy";
          else m.buyAdvice = "substitutable";
        }
        const byInclusion = (a: EdhrecCard, b: EdhrecCard) => inclusionPct(b) - inclusionPct(a);
        owned.sort(byInclusion);
        missing.sort(byInclusion);
        return { category: list.tag, header: list.header, owned, missing };
      });
    },
  },

  actions: {
    // Makes a new deck for a commander, builds it and saves it. Nothing changes until
    // all the data is there. Resolves to false when the user went elsewhere meanwhile.
    async start(commander: Card, isStillWanted: () => boolean): Promise<boolean> {
      const recs = await fetchRecs(commander.name);
      await useCardsStore().load(namesIn(recs));
      if (!isStillWanted()) return false;
      const owned = useCollectionStore().getOwned(commander.name);
      const scryfallId = owned?.scryfallId || commander.id;
      const now = new Date().toISOString();
      this.session = {
        id: `${edhrecSlug(commander.name)}-${Date.now()}`,
        name: commander.name,
        commanderName: commander.name,
        commanderScryfallId: scryfallId,
        colorIdentity: commander.colors,
        cards: [
          {
            name: commander.name,
            scryfallId,
            category: "commander",
            fromCollection: !!owned,
            source: "commander",
          },
        ],
        createdAt: now,
        updatedAt: now,
      };
      this.edhrec = recs.page;
      this.averageDeck = recs.averageDeck;
      this.averageFailed = recs.averageFailed;
      this.error = null;
      this.build();
      await this.save();
      return true;
    },

    loadSession(session: DeckSession) {
      this.session = { ...session };
      this.edhrec = null;
      this.averageDeck = null;
      this.averageFailed = false;
    },

    // Loads the recommendations for the open deck. The answer is dropped when another
    // deck was opened meanwhile.
    async loadRecs() {
      if (!this.session) return;
      const { id, commanderName, commanderSlug } = this.session;
      const isOpen = () => this.session?.id === id;
      this.loadingRecs = true;
      this.error = null;
      try {
        const recs = await fetchRecs(commanderName, commanderSlug);
        if (!isOpen()) return;
        this.edhrec = recs.page;
        this.averageDeck = recs.averageDeck;
        this.averageFailed = recs.averageFailed;
      } catch (err) {
        if (isOpen()) this.error = err instanceof Error ? err.message : String(err);
      } finally {
        if (isOpen()) this.loadingRecs = false;
      }
    },

    // Loads the card data of the deck and of the recommendations, then brings the deck
    // up to date with it and with the collection.
    async loadCards(): Promise<void> {
      if (!this.session) return;
      const { id } = this.session;
      const page = this.edhrec;
      await useCardsStore().load([
        ...this.deckCards.map((c) => c.name),
        ...(page ? namesIn({ page, averageDeck: this.averageDeck }) : []),
      ]);
      if (this.session?.id === id) this.refresh();
    },

    // Cards bought or sold since the deck was saved: the owned ones are marked as such,
    // and a bought card takes its slot. Also fills in missing Scryfall IDs.
    refresh() {
      if (!this.session) return;
      const collection = useCollectionStore();
      const { cards, slots } = this.session;
      const isBought = (slot: DeckSlot) => collection.isOwned(slot.ideal.name);
      const next = cards.map((card) => ({
        ...card,
        scryfallId: card.scryfallId || useCardsStore().find(card.name)?.id,
        // Everybody has basic lands, and an empty collection may not have been read
        fromCollection:
          BASIC_NAMES.has(card.name) || !collection.count
            ? card.fromCollection
            : collection.isOwned(card.name),
      }));
      for (const { ideal } of slots?.filter(isBought) ?? []) {
        next.push({
          ...ideal,
          scryfallId: collection.getOwned(ideal.name)?.scryfallId || ideal.scryfallId,
          category: "",
          fromCollection: true,
          quantity: 1,
          source: "edhrec",
        });
      }
      if (JSON.stringify(next) === JSON.stringify(cards)) return;
      this.session = { ...this.session, cards: next, slots: slots?.filter((s) => !isBought(s)) };
      this.touch();
    },

    // Asks EDHREC again for the average deck that didn't arrive
    async retryAverageDeck() {
      await this.loadRecs();
      if (this.error || this.averageFailed) return;
      await this.loadCards();
      this.build();
    },

    // Builds the deck again with the current collection and rules. The cards added by
    // hand stay, and so do the picks for the slots that are still there.
    build(newRules?: BuildRules) {
      if (!this.session || !this.edhrec) return;
      const rules = newRules ?? this.rules;
      const old = this.session.slots ?? [];
      const bought = new Set(this.slotsToBuy.map((s) => cardKey(s.ideal.name)));
      const buyAll = old.length > 0 && bought.size === old.length;
      const { cards, slots } = buildDeck({
        colors: this.session.colorIdentity,
        page: this.edhrec,
        averageDeck: this.averageDeck,
        kept: this.session.cards.filter((c) => c.category === "commander" || c.source === "manual"),
        removed: this.session.removed ?? [],
        owned: useCollectionStore().ownedByName,
        find: useCardsStore().find,
        typeShare: useCardsStore().typeShare,
        rules,
      });
      for (const slot of slots) {
        if (buyAll || bought.has(cardKey(slot.ideal.name))) slot.pick = "buy";
      }
      this.session = { ...this.session, cards, slots, rules };
      this.touch();
    },

    pickSlot(slot: DeckSlot, pick: SlotPick) {
      slot.pick = pick;
      this.touch();
    },

    // Buys the `amount` most useful cards and fills the other slots
    buyMostUseful(amount: number) {
      this.session?.slots?.forEach((slot, i) => {
        slot.pick = i < amount ? "buy" : "fill";
      });
      this.touch();
    },

    // Adds a card by hand. In a full deck it takes the place of the least useful slot.
    addCard(card: {
      name: string;
      category: string;
      scryfallId?: string;
      fromCollection: boolean;
      inclusion?: number;
    }) {
      if (!this.session || this.deckNames.has(cardKey(card.name))) return;
      this.session.removed = this.session.removed?.filter((n) => cardKey(n) !== cardKey(card.name));
      const slots = this.session.slots ?? [];
      const own = slots.find((s) => cardKey(s.ideal.name) === cardKey(card.name));
      if (own && !card.fromCollection) return this.pickSlot(own, "buy");

      this.session.cards.push({ ...card, quantity: 1, source: "manual" });
      if (own) this.dropSlot(own);
      else if (this.deckSize > DECK_SIZE) {
        const cards = useCardsStore();
        const land = isLand(cards.find(card.name));
        const sameKind = slots.filter((s) => isLand(cards.find(s.ideal.name)) === land);
        const value = (s: DeckSlot) => (s.pick === "buy" ? 2 : s.owned?.match === "good" ? 1 : 0);
        // The slots go from the most to the least useful
        const [weakest] = (sameKind.length ? sameKind : [...slots])
          .reverse()
          .sort((a, b) => value(a) - value(b));
        if (weakest) this.dropSlot(weakest);
      }
      this.touch();
    },

    // Removes a card from the deck. When it comes from a slot, a card to buy makes way
    // for the owned one, and an owned card takes the slot away with it.
    removeCard(name: string) {
      if (!this.session) return;
      const isIt = (c: { name: string }) => cardKey(c.name) === cardKey(name);
      const { cards, slots = [], removed = [] } = this.session;
      const slot = slots.find((s) => isIt(s.pick === "buy" ? s.ideal : (s.owned ?? s.ideal)));
      if (slot?.pick === "buy") {
        slot.pick = "fill";
      } else {
        this.session.cards = cards.filter((c) => c.category === "commander" || !isIt(c));
        this.session.removed = [...removed, name];
        if (slot) this.dropSlot(slot);
      }
      this.touch();
    },

    // Adds or takes away copies of a basic land
    changeBasic(name: string, amount: number) {
      if (!this.session) return;
      const card = this.session.cards.find((c) => c.name === name);
      if (card) {
        card.quantity = (card.quantity ?? 1) + amount;
        if (card.quantity < 1) this.session.cards = this.session.cards.filter((c) => c !== card);
      } else if (amount > 0) {
        this.session.cards.push({
          name,
          scryfallId: useCardsStore().find(name)?.id,
          category: "lands",
          fromCollection: true,
          quantity: amount,
          source: "edhrec",
        });
      }
      this.touch();
    },

    dropSlot(slot: DeckSlot) {
      if (!this.session?.slots) return;
      this.session.slots = this.session.slots.filter((s) => s !== slot);
    },

    removeAllNonCommander() {
      if (!this.session) return;
      this.session.cards = this.session.cards.filter((c) => c.category === "commander");
      this.session.slots = [];
      this.session.removed = [];
      this.touch();
    },

    renameSession(name: string) {
      if (!this.session) return;
      this.session.name = name;
      this.touch();
    },

    // The deck page saves when this date changes
    touch() {
      if (this.session) this.session.updatedAt = new Date().toISOString();
    },

    async save() {
      if (!this.session) return;
      await useSessionsStore().upsert({ ...this.session });
    },

    exportText(): string {
      if (!this.session) return "";
      const lines = [
        `// ${this.session.name}`,
        `// Commander: ${this.session.commanderName}`,
        `// Total: ${this.deckSize}/${DECK_SIZE}`,
        "",
        `1 ${this.session.commanderName}`,
        "",
      ];
      for (const { group, cards, count } of this.deckByType) {
        if (group === "Commander") continue;
        lines.push(`// ${group} (${count})`);
        for (const c of cards) lines.push(`${c.quantity ?? 1} ${c.name}`);
        lines.push("");
      }
      return lines.join("\n");
    },
  },
});
