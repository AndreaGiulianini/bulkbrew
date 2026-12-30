<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useCollectionStore } from "~/stores/collection";
import { useDeckStore } from "~/stores/deck";
import { usePricesStore } from "~/stores/prices";
import { useSessionsStore } from "~/stores/sessions";
import { cardKey } from "~/utils/slug";
import type { EnrichedRec } from "~~/shared/types";

const deck = useDeckStore();
const collection = useCollectionStore();
const prices = usePricesStore();
const sessions = useSessionsStore();
const exportDialog = ref<HTMLDialogElement | null>(null);
const exportText = ref("");
const copied = ref(false);
const view = ref<"deck" | "recs">("deck");
const collapsedCategories = ref<Set<string>>(new Set());

function toggleCategory(tag: string) {
  const next = new Set(collapsedCategories.value);
  if (next.has(tag)) next.delete(tag);
  else next.add(tag);
  collapsedCategories.value = next;
}

function expandAllCategories() {
  collapsedCategories.value = new Set();
}

function collapseAllCategories() {
  collapsedCategories.value = new Set(deck.categories.map((c) => c.category));
}

function inDeckCount(recs: { name: string }[]): number {
  let n = 0;
  for (const r of recs) if (deck.deckNames.has(cardKey(r.name))) n++;
  return n;
}

// The address has the deck, so it stays open after a reload
const route = useRoute();
watch(() => route.query.deck, openDeck, { immediate: true });

async function openDeck() {
  const id = route.query.deck;
  if (id && deck.session?.id !== id) {
    await sessions.refresh();
    const saved = sessions.sessions.find((s) => s.id === id);
    if (saved) deck.loadSession(saved);
  }
  if (!deck.session) {
    await navigateTo("/commander");
    return;
  }
  await collection.load();
  if (!deck.edhrec) await deck.loadRecs();
  await deck.loadCards().catch((err) => handleError("Loading card data", err));
}

const commanderOwned = computed(() => deck.session?.cards[0]?.fromCollection !== false);

const sizeColor = computed(() => {
  const s = deck.deckSize;
  if (s === 100) return "text-emerald-400";
  if (s >= 95) return "text-amber-400";
  return "text-neutral-300";
});

const COLOR_TINTS: Record<string, string> = {
  W: "#fffbd5",
  U: "#aae0fa",
  B: "#8a7d7a",
  R: "#f9aa8f",
  G: "#9bd3ae",
  C: "#c0bab6",
};
const commanderGlow = computed(() => {
  const ids = deck.session?.colorIdentity ?? [];
  const tints = ids.length ? ids.map((c) => COLOR_TINTS[c] ?? COLOR_TINTS.C) : [COLOR_TINTS.C];
  if (tints.length === 1) return `radial-gradient(circle, ${tints[0]}66, transparent 70%)`;
  const stops = tints.map((t, i) => `${t}55 ${(i / tints.length) * 100}%`).join(", ");
  return `conic-gradient(${stops}, ${tints[0]}55)`;
});

const PROGRESS_R = 34;
const progressCircumference = 2 * Math.PI * PROGRESS_R;
const progressOffset = computed(() => {
  const pct = Math.min(1, deck.deckSize / 100);
  return progressCircumference * (1 - pct);
});
const progressStroke = computed(() => {
  const s = deck.deckSize;
  if (s === 100) return "#70a288"; // emerald-500
  if (s >= 95) return "#f79f79"; // amber-400
  return "#525252";
});

const actionError = ref<string | null>(null);
function handleError(action: string, err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  actionError.value = `${action} failed: ${msg}`;
}

// Every change is saved right away
watch(
  () => deck.session?.updatedAt,
  () => deck.save().catch((err) => handleError("Saving the deck", err)),
);

// Prices of the cards to buy: one request when the deck opens or is built again
watch(
  () => [...deck.shoppingList, ...(deck.session?.slots ?? []).map((s) => s.ideal.name)],
  (names) => prices.load(names),
  { immediate: true },
);

function retryAverageDeck() {
  deck.retryAverageDeck().catch((err) => handleError("Loading card data", err));
}

function rebuildOldDeck() {
  if (confirm("Build this deck again? Only the cards you added by hand stay.")) deck.build();
}

function doExport() {
  exportText.value = deck.exportText();
  exportDialog.value?.showModal();
}

async function copyDeck() {
  await navigator.clipboard.writeText(deck.exportText());
  copied.value = true;
  setTimeout(() => {
    copied.value = false;
  }, 2000);
}

function addRec(category: string, rec: EnrichedRec) {
  deck.addCard({
    name: rec.name,
    category,
    scryfallId: rec.ownedScryfallId || rec.id,
    fromCollection: rec.owned,
    inclusion:
      rec.num_decks && rec.potential_decks ? rec.num_decks / rec.potential_decks : undefined,
  });
}

function removeCard(name: string) {
  deck.removeCard(name);
}

function inDeck(name: string): boolean {
  return deck.deckNames.has(cardKey(name));
}
</script>

<template>
  <div v-if="!deck.session" class="text-neutral-400">No active session.</div>
  <div v-else class="space-y-4">
    <!-- On phones the stats go last, after the choice between Fill and Buy -->
    <div class="grid gap-4 md:grid-cols-[auto_minmax(0,1fr)]">
    <!-- Commander and actions -->
    <div class="relative bg-linear-to-br from-neutral-900 via-neutral-900 to-neutral-950 border border-neutral-800 rounded-xl p-3 md:p-5 overflow-hidden">
      <!-- Color-identity glow backdrop -->
      <div
        class="pointer-events-none absolute -top-20 -left-20 w-64 h-64 rounded-full opacity-20 blur-3xl"
        :style="{ background: commanderGlow }"
      />

      <div class="flex gap-4 md:gap-5">
        <!-- Commander card -->
        <div class="relative w-24 md:w-32 shrink-0 self-start">
          <div
            class="absolute inset-[-3px] rounded-lg opacity-70"
            :style="{ background: commanderGlow, filter: 'blur(8px)' }"
          />
          <div class="relative rounded-lg overflow-hidden ring-1 ring-white/10">
            <CardImage
              :name="deck.session.commanderName"
              :scryfall-id="deck.session.commanderScryfallId"
              size="normal"
              hover-preview
              eager
            />
            <span
              v-if="!commanderOwned"
              class="absolute bottom-1 left-1 right-1 px-1.5 py-0.5 rounded-sm bg-rose-950/85 text-rose-200 text-[9px] md:text-[10px] font-semibold tracking-wide text-center ring-1 ring-rose-700/60 shadow-sm"
              title="This commander isn't in your collection — buy or borrow it to play this deck"
            >
              Not in collection
            </span>
          </div>
        </div>

        <!-- Name + actions -->
        <div class="flex-1 md:flex-none md:shrink-0 min-w-0 md:max-w-xs flex flex-col gap-3">
          <div class="min-w-0 space-y-1.5">
            <input
              :value="deck.session.name"
              aria-label="Deck name"
              class="bg-transparent border-b border-transparent hover:border-neutral-700 focus:border-emerald-500 outline-hidden text-lg md:text-xl font-bold w-full"
              @input="deck.renameSession(($event.target as HTMLInputElement).value)"
            />
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-xs text-neutral-400 truncate">{{ deck.session.commanderName }}</span>
              <div class="flex gap-1">
                <span
                  v-for="color in deck.session.colorIdentity"
                  :key="color"
                  :class="`mana-${color}`"
                  class="w-5 h-5 rounded-full inline-flex items-center justify-center text-xs font-bold shadow-xs"
                >{{ color }}</span>
                <span
                  v-if="!deck.session.colorIdentity.length"
                  class="mana-C w-5 h-5 rounded-full inline-flex items-center justify-center text-xs font-bold shadow-xs"
                >C</span>
              </div>
            </div>
          </div>

          <div v-if="actionError" class="text-rose-400 text-xs bg-rose-950/40 rounded-sm border border-rose-900/60 px-2.5 py-1.5 flex items-start gap-2">
            <span aria-hidden="true">⚠</span>
            <span class="flex-1 min-w-0 wrap-break-word">{{ actionError }}</span>
            <button class="text-rose-300 hover:text-white shrink-0" aria-label="Dismiss error" @click="actionError = null">×</button>
          </div>
          <p v-if="deck.averageFailed" class="text-sm text-amber-300" role="status">
            EDHREC's average deck didn't load, so a build uses only its recommendations.
            <button
              type="button"
              class="underline hover:text-amber-200"
              :disabled="deck.loadingRecs"
              @click="retryAverageDeck"
            >
              Build with the average deck
            </button>
          </p>
          <p v-if="deck.deckSize > 100" class="text-xs text-amber-300">
            {{ deck.deckSize - 100 }} too many: a Commander deck has exactly 100 cards.
          </p>
          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              class="px-3 py-1.5 text-sm rounded-lg bg-neutral-800 hover:bg-neutral-700 transition-colors"
              @click="copyDeck"
            >
              {{ copied ? "Copied" : "Copy decklist" }}
            </button>
            <button
              type="button"
              class="px-3 py-1.5 text-sm rounded-lg bg-neutral-800 hover:bg-neutral-700 transition-colors"
              @click="doExport"
            >
              Export
            </button>
          </div>
        </div>
      </div>

    </div>

    <!-- Stats and progress ring -->
    <div class="order-last md:order-none min-w-0 bg-neutral-900 border border-neutral-800 rounded-xl p-3 md:p-5 flex flex-col sm:flex-row gap-4 sm:gap-5 items-start">
        <!-- Progress ring -->
        <div
          class="relative w-24 h-24 shrink-0 flex items-center justify-center mx-auto sm:mx-0"
          role="img"
          :aria-label="`Deck progress: ${deck.deckSize} of 100 cards`"
        >
          <svg viewBox="0 0 80 80" class="w-24 h-24 -rotate-90" aria-hidden="true">
            <circle cx="40" cy="40" r="34" fill="none" stroke="rgb(38 38 38)" stroke-width="6" />
            <circle
              cx="40"
              cy="40"
              r="34"
              fill="none"
              :stroke="progressStroke"
              stroke-width="6"
              stroke-linecap="round"
              :stroke-dasharray="progressCircumference"
              :stroke-dashoffset="progressOffset"
              class="transition-[stroke-dashoffset] duration-500"
            />
          </svg>
          <div class="absolute inset-0 flex flex-col items-center justify-center">
            <div class="text-2xl font-bold tabular-nums leading-none" :class="sizeColor">
              {{ deck.deckSize }}
            </div>
            <div class="text-[10px] text-neutral-500 mt-0.5">of 100</div>
          </div>
        </div>

        <!-- Stats -->
        <div class="flex-1 min-w-0 w-full space-y-2">
          <DeckStats
            :stats="deck.stats"
            :land-target="deck.rules.landTarget"
            :role-targets="deck.roleTargets"
          />
          <!-- Source breakdown. Newer decks have the Fill or Buy panel instead -->
          <div
            v-if="!deck.session.slots && deck.sourceBreakdown.edhrec > 0"
            class="flex flex-wrap items-center gap-2 text-[11px]"
            aria-label="Deck composition by source"
          >
            <span
              class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-950/60 text-emerald-300 ring-1 ring-emerald-700/50"
              title="Cards EDHREC recommends for this commander"
            >
              <span aria-hidden="true">★</span>
              <span class="tabular-nums">{{ deck.sourceBreakdown.edhrec }} EDHREC</span>
            </span>
            <span
              v-if="deck.sourceBreakdown.filler > 0"
              class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-amber-950/60 text-amber-300 ring-1 ring-amber-700/50"
              title="Cards added from your collection by global popularity (not on-theme recommendations)"
            >
              <span aria-hidden="true">·</span>
              <span class="tabular-nums">{{ deck.sourceBreakdown.filler }} filler</span>
            </span>
            <span
              v-if="deck.sourceBreakdown.manual > 0"
              class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-neutral-800 text-neutral-300 ring-1 ring-neutral-700"
              title="Cards you added manually"
            >
              <span class="tabular-nums">{{ deck.sourceBreakdown.manual }} manual</span>
            </span>
          </div>
        </div>
    </div>

    <FillOrBuy v-if="deck.session.slots && deck.deckSize > 1" class="md:col-span-2" />
    <section
      v-else-if="!deck.session.slots"
      class="md:col-span-2 rounded-xl bg-neutral-900 border border-neutral-800 p-3 md:p-5 flex flex-wrap items-center justify-between gap-3 text-sm"
    >
      <p class="text-neutral-300">
        This deck was made before you could choose between filling and buying the missing cards.
      </p>
      <button
        type="button"
        class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 font-semibold"
        :disabled="!deck.edhrec"
        @click="rebuildOldDeck"
      >
        Build it again
      </button>
    </section>
    </div>
    <BuildOptions />

    <!-- View toggle -->
    <div class="flex gap-1 border-b border-neutral-800">
      <button
        class="px-4 py-2 text-sm font-medium border-b-2 transition-colors"
        :class="
          view === 'deck'
            ? 'border-emerald-500 text-white'
            : 'border-transparent text-neutral-400 hover:text-white'
        "
        @click="view = 'deck'"
      >
        My Deck ({{ deck.deckSize }})
      </button>
      <button
        class="px-4 py-2 text-sm font-medium border-b-2 transition-colors"
        :class="
          view === 'recs'
            ? 'border-emerald-500 text-white'
            : 'border-transparent text-neutral-400 hover:text-white'
        "
        @click="view = 'recs'"
      >
        Recommendations
      </button>
    </div>

    <!-- Deck grid view -->
    <section v-if="view === 'deck'" class="space-y-6">
      <div v-if="deck.deckSize === 1" class="text-neutral-500 text-sm py-8 text-center">
        Empty deck.
        <button
          class="text-emerald-400 hover:text-emerald-300 underline"
          @click="deck.build()"
        >
          Build it from your collection
        </button>
        or browse
        <button
          class="text-emerald-400 hover:text-emerald-300 underline"
          @click="view = 'recs'"
        >
          Recommendations
        </button>.
      </div>
      <!-- Legend: explains the border colors + corner badges on each deck tile -->
      <div
        v-else-if="!deck.session.slots"
        class="bg-neutral-900 border border-neutral-800 rounded-sm p-3 text-xs space-y-1.5"
      >
        <div class="text-neutral-500 uppercase tracking-wider text-[10px]">Legend</div>
        <div class="flex flex-wrap gap-x-4 gap-y-2 text-neutral-300 items-center">
          <span class="flex items-center gap-1.5">
            <span class="w-3 h-3 rounded-sm border-2 border-emerald-700/60 inline-block" />
            Owned
          </span>
          <span class="flex items-center gap-1.5">
            <span class="w-3 h-3 rounded-sm border-2 border-rose-700/60 inline-block" />
            Missing (to buy)
          </span>
          <span class="flex items-center gap-1.5">
            <span
              class="w-4 h-4 rounded-full bg-emerald-600/90 text-white text-[10px] font-bold inline-flex items-center justify-center"
            >★</span>
            EDHREC pick
          </span>
          <span class="flex items-center gap-1.5">
            <span
              class="w-4 h-4 rounded-full bg-amber-600/80 text-white text-[11px] font-bold inline-flex items-center justify-center leading-none"
            >·</span>
            Filler
          </span>
          <span class="flex items-center gap-1.5">
            <span class="bg-black/80 text-amber-300 text-[10px] font-bold px-1.5 py-0.5 rounded-sm tabular-nums">
              ×2
            </span>
            Quantity
          </span>
        </div>
      </div>
      <div
        v-for="grp in deck.fixedByType"
        :key="grp.group"
        class="space-y-2"
      >
        <h3 class="text-sm font-semibold text-neutral-300">
          {{ grp.group }}
          <span class="text-neutral-500 font-normal">({{ grp.count }})</span>
        </h3>
        <div
          class="grid gap-2"
          style="grid-template-columns: repeat(auto-fill, minmax(100px, 1fr))"
        >
          <DeckCardTile
            v-for="c in grp.cards"
            :key="c.name"
            :name="c.name"
            :scryfall-id="c.scryfallId"
            :from-collection="c.fromCollection"
            :quantity="c.quantity"
            :source="c.source"
            :removable="grp.group !== 'Commander' && !deck.basics.some((b) => b.name === c.name)"
            @remove="removeCard(c.name)"
          />
        </div>
      </div>
      <div v-if="deck.deckSize > 1" class="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <span class="font-semibold text-neutral-300">Basic lands</span>
        <span v-for="b in deck.basics" :key="b.name" class="inline-flex items-center gap-2">
          <button
            type="button"
            class="w-7 h-7 rounded-md bg-neutral-700 hover:bg-neutral-600 disabled:opacity-40 font-bold"
            :aria-label="`Remove one ${b.name}`"
            :disabled="!b.quantity"
            @click="deck.changeBasic(b.name, -1)"
          >
            −
          </button>
          <span class="tabular-nums">{{ b.quantity }} {{ b.name }}</span>
          <button
            type="button"
            class="w-7 h-7 rounded-md bg-neutral-700 hover:bg-neutral-600 font-bold"
            :aria-label="`Add one ${b.name}`"
            @click="deck.changeBasic(b.name, 1)"
          >
            +
          </button>
        </span>
      </div>
      <div v-if="deck.slotGroups.length" id="open-slots" class="space-y-4 scroll-mt-4">
        <h2 class="text-lg font-semibold">Open slots</h2>
        <div v-for="group in deck.slotGroups" :key="group.label" class="space-y-2">
          <h3 class="text-sm font-semibold text-neutral-300">
            {{ group.label }}
            <span class="text-neutral-500 font-normal">({{ group.slots.length }})</span>
          </h3>
          <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
            <DeckSlotRow
              v-for="slot in group.slots"
              :key="slot.ideal.name"
              :slot="slot"
              @pick="deck.pickSlot(slot, $event)"
            />
          </div>
        </div>
      </div>
    </section>

    <!-- Recommendations view -->
    <section v-else class="space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-3 bg-neutral-900 border border-neutral-800 rounded-sm p-3">
        <div class="text-xs text-neutral-400 space-y-1">
          <div>Click a card to add or remove it from your deck.</div>
          <div class="flex gap-3">
            <span class="flex items-center gap-1.5">
              <span class="w-2.5 h-2.5 rounded-xs bg-emerald-700 inline-block" />
              Owned
            </span>
            <span class="flex items-center gap-1.5">
              <span class="w-2.5 h-2.5 rounded-xs bg-neutral-700 inline-block" />
              Missing
            </span>
            <span class="flex items-center gap-1.5">
              <span class="w-2.5 h-2.5 rounded-xs ring-1 ring-amber-500 bg-neutral-900 inline-block" />
              Already in deck
            </span>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <label class="text-xs text-neutral-400 flex items-center gap-1.5">
            <input v-model="deck.showMissing" type="checkbox" />
            Show missing
          </label>
          <button
            class="text-xs px-2 py-1 rounded-sm bg-neutral-800 hover:bg-neutral-700"
            @click="expandAllCategories"
          >
            Expand all
          </button>
          <button
            class="text-xs px-2 py-1 rounded-sm bg-neutral-800 hover:bg-neutral-700"
            @click="collapseAllCategories"
          >
            Collapse all
          </button>
        </div>
      </div>

      <div v-if="deck.loadingRecs" class="text-neutral-400">Loading EDHREC recs...</div>
      <div v-else-if="deck.error" class="text-rose-400">{{ deck.error }}</div>

      <div
        v-for="cat in deck.categories"
        :key="cat.category"
        class="border border-neutral-800 rounded-sm overflow-hidden"
      >
        <button
          class="w-full flex items-center gap-3 px-3 py-2 bg-neutral-900 hover:bg-neutral-800 text-left"
          @click="toggleCategory(cat.category)"
        >
          <span class="text-neutral-500 text-xs w-4 shrink-0">
            {{ collapsedCategories.has(cat.category) ? '▸' : '▾' }}
          </span>
          <span class="font-semibold flex-1 min-w-0 truncate">{{ cat.header }}</span>
          <span
            class="text-xs px-1.5 py-0.5 rounded-sm bg-amber-900/40 text-amber-300 tabular-nums"
            :title="'In your deck'"
          >
            {{ inDeckCount([...cat.owned, ...cat.missing]) }} in deck
          </span>
          <span
            class="text-xs px-1.5 py-0.5 rounded-sm bg-emerald-900/40 text-emerald-300 tabular-nums"
            :title="'Owned in your collection'"
          >
            {{ cat.owned.length }} owned
          </span>
          <span
            class="text-xs px-1.5 py-0.5 rounded-sm bg-rose-900/30 text-rose-300 tabular-nums"
            :title="'Not in your collection'"
          >
            {{ cat.missing.length }} missing
          </span>
        </button>

        <div
          v-if="!collapsedCategories.has(cat.category)"
          class="p-3 space-y-3 bg-neutral-950"
        >
          <div v-if="cat.owned.length">
            <h3 class="text-xs uppercase text-emerald-400 tracking-wider mb-1.5">Owned</h3>
            <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-1.5">
              <CardChip
                v-for="c in cat.owned"
                :key="c.name"
                :name="c.name"
                :scryfall-id="c.ownedScryfallId"
                :num-decks="c.num_decks"
                :potential-decks="c.potential_decks"
                :owned="true"
                :owned-quantity="c.ownedQuantity"
                :in-deck="inDeck(c.name)"
                @add="addRec(cat.category, c)"
                @remove="removeCard(c.name)"
              />
            </div>
          </div>

          <div v-if="deck.showMissing && cat.missing.length">
            <h3 class="text-xs uppercase text-rose-300 tracking-wider mb-1.5">
              Missing (top 20)
            </h3>
            <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-1.5">
              <CardChip
                v-for="c in cat.missing.slice(0, 20)"
                :key="c.name"
                :name="c.name"
                :scryfall-id="c.id"
                :num-decks="c.num_decks"
                :potential-decks="c.potential_decks"
                :owned="false"
                :buy-advice="c.buyAdvice"
                :in-deck="inDeck(c.name)"
                @add="addRec(cat.category, c)"
                @remove="removeCard(c.name)"
              />
            </div>
          </div>

          <div
            v-if="!cat.owned.length && (!deck.showMissing || !cat.missing.length)"
            class="text-xs text-neutral-500 py-2"
          >
            No cards to show for this category.
          </div>
        </div>
      </div>
    </section>

    <dialog
      ref="exportDialog"
      aria-labelledby="export-title"
      class="m-auto bg-neutral-900 text-neutral-200 border border-neutral-700 rounded-lg max-w-2xl w-[calc(100%-2rem)] p-4 backdrop:bg-black/70"
      @click.self="exportDialog?.close()"
    >
      <div class="space-y-3">
        <div class="flex items-center justify-between">
          <h3 id="export-title" class="font-semibold">Export decklist</h3>
          <button
            type="button"
            class="text-neutral-400 hover:text-white px-2"
            aria-label="Close"
            @click="exportDialog?.close()"
          >
            ×
          </button>
        </div>
        <textarea
          v-model="exportText"
          aria-label="Decklist"
          class="w-full h-96 p-3 bg-neutral-950 border border-neutral-700 rounded-sm font-mono text-sm"
          readonly
        />
        <div class="flex gap-2 justify-end">
          <button
            type="button"
            class="px-3 py-1.5 rounded-sm bg-emerald-600 hover:bg-emerald-500 text-sm"
            @click="copyDeck"
          >
            {{ copied ? "Copied" : "Copy to clipboard" }}
          </button>
        </div>
      </div>
    </dialog>
  </div>
</template>
