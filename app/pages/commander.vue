<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useCardsStore } from "~/stores/cards";
import { useCollectionStore } from "~/stores/collection";
import { useDeckStore } from "~/stores/deck";
import { isBasicLand } from "~/utils/card-types";
import { runWithConcurrency } from "~/utils/concurrency";
import { getAverageDeck } from "~/utils/edhrec";
import { cardKey, edhrecSlug } from "~/utils/slug";
import { type Card, frontFaceName, UNRANKED } from "~~/shared/card";

// Each commander takes one request to EDHREC, so they are compared in batches
const BATCH = 24;
const CONCURRENCY = 4;
const MAX_FAILURES = 3;
// A search compares its results only when it's specific enough and the typing stops
const MIN_SEARCH = 3;
const SEARCH_DELAY_MS = 600;

const cards = useCardsStore();
const collection = useCollectionStore();
const deck = useDeckStore();

const scope = ref<"mine" | "all">("mine");
const search = ref("");
const limit = ref(BATCH);
const loading = ref(true);
const loadError = ref(false);

const picking = shallowRef<Card | null>(null);
const pickError = ref<string | null>(null);

onMounted(async () => {
  await collection.load();
  await loadCards();
});

async function loadCards() {
  loading.value = true;
  loadError.value = false;
  try {
    await cards.load(collection.cards.map((c) => c.name));
    if (!collection.commanders.length) scope.value = "all";
  } catch {
    loadError.value = true;
  } finally {
    loading.value = false;
  }
}

// --- How much of each average deck the user owns ---

interface Share {
  owned: number;
  total: number;
}

// Null when EDHREC has no average deck for the commander
const shares = ref(new Map<string, Share | null>());
const comparing = ref(false);
const compareFailed = ref(false);

const candidates = computed(() => {
  const query = cardKey(search.value);
  const list = scope.value === "mine" ? collection.commanders : cards.commanders;
  return query ? list.filter((c) => cardKey(c.name).includes(query)) : list;
});
const batch = computed(() => candidates.value.slice(0, limit.value));

// The most complete decks first. Commanders not compared yet stay last, by popularity.
const shown = computed(() => {
  const completeness = (c: Card) => {
    const share = shares.value.get(c.name);
    return share ? share.owned / share.total : -1;
  };
  return [...batch.value].sort((a, b) => completeness(b) - completeness(a));
});

let currentRun = 0;
let timer = 0;

async function compare() {
  const run = ++currentRun;
  compareFailed.value = false;
  const todo = batch.value.filter((c) => !shares.value.has(c.name));
  comparing.value = todo.length > 0;
  if (!todo.length) return;
  const found = new Map<string, Share | null>();
  let failures = 0;
  await runWithConcurrency(todo, CONCURRENCY, async (c) => {
    // Stop when the user moved on, or when EDHREC is down
    if (run !== currentRun || failures >= MAX_FAILURES) return;
    try {
      const average = await getAverageDeck(edhrecSlug(frontFaceName(c.name)));
      // Basic lands aren't counted: everybody has them
      const names = average?.map((a) => a.name).filter((name) => !isBasicLand(cards.find(name)));
      found.set(
        c.name,
        names ? { owned: names.filter(collection.isOwned).length, total: names.length } : null,
      );
    } catch {
      failures += 1;
    }
  });
  // All together, so the cards move only once
  shares.value = new Map([...shares.value, ...found]);
  if (run !== currentRun) return;
  compareFailed.value = failures > 0;
  comparing.value = false;
}

// Right away too: the cards are already loaded when coming from an import or a deck
watch(
  batch,
  () => {
    clearTimeout(timer);
    const query = search.value.trim();
    if (query && query.length < MIN_SEARCH) {
      currentRun += 1;
      comparing.value = false;
      return;
    }
    comparing.value = batch.value.some((c) => !shares.value.has(c.name));
    timer = window.setTimeout(compare, query ? SEARCH_DELAY_MS : 0);
  },
  { immediate: true },
);

watch([scope, search], () => {
  limit.value = BATCH;
});

onBeforeUnmount(() => {
  clearTimeout(timer);
  currentRun += 1;
  picking.value = null;
});

const notLegal = computed(() => {
  const names = collection.notLegal;
  const more = names.length - 5;
  return names.slice(0, 5).join(", ") + (more > 0 ? ` and ${more} more` : "");
});

function openDeckPage() {
  return navigateTo({ path: "/build", query: { deck: deck.session?.id } });
}

async function pick(card: Card) {
  if (picking.value) return;
  picking.value = card;
  pickError.value = null;
  try {
    // Leaving this page cancels
    if (await deck.start(card, () => picking.value === card)) await openDeckPage();
  } catch (err) {
    pickError.value = err instanceof Error ? err.message : String(err);
    picking.value = null;
  }
}

const SCOPES = [
  { scope: "mine", label: "Only mine" },
  { scope: "all", label: "All commanders" },
] as const;
</script>

<template>
  <div class="space-y-4">
    <div>
      <h1 class="text-2xl font-bold">Choose a commander</h1>
      <p class="text-neutral-400 text-sm">
        The decks you are closest to come first. We count how many cards of EDHREC's average deck
        you own, without the basic lands.
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-3">
      <div
        class="flex rounded-md bg-neutral-950 border border-neutral-800 p-0.5 text-sm font-semibold"
        role="group"
        aria-label="Which commanders to show"
      >
        <button
          v-for="s in SCOPES"
          :key="s.scope"
          type="button"
          class="px-3 py-1.5 rounded-sm transition-colors"
          :class="scope === s.scope ? 'bg-emerald-600 text-white' : 'text-neutral-400 hover:text-white'"
          :aria-pressed="scope === s.scope"
          @click="scope = s.scope"
        >
          {{ s.label }}
        </button>
      </div>
      <input
        v-model="search"
        type="search"
        placeholder="Search..."
        aria-label="Search commanders"
        class="flex-1 min-w-48 max-w-md px-3 py-2 rounded-sm bg-neutral-900 border border-neutral-700 focus:outline-hidden focus:border-emerald-500"
      />
    </div>

    <div v-if="collection.error" class="text-rose-400">{{ collection.error }}</div>
    <div v-if="pickError" class="text-rose-400 text-sm">{{ pickError }}</div>

    <div v-if="!loading && !collection.count" class="text-amber-300 text-sm">
      Your collection is empty.
      <NuxtLink to="/" class="underline hover:text-amber-200">Import it</NuxtLink>
      to see how much of each deck you own.
    </div>

    <div v-if="loadError" class="text-amber-300 text-sm">
      The card data didn't load.
      <button type="button" class="underline hover:text-amber-200" @click="loadCards">
        Try again
      </button>
    </div>
    <div v-else class="text-sm text-neutral-400" aria-live="polite">
      <template v-if="loading">Loading card data…</template>
      <template v-else-if="comparing">Counting your cards…</template>
      <template v-else-if="compareFailed">
        EDHREC didn't answer for some commanders.
        <button type="button" class="underline hover:text-white" @click="compare">Try again</button>
      </template>
      <template v-else-if="candidates.length > shown.length">
        The {{ shown.length }} most popular of {{ candidates.length.toLocaleString() }} commanders
      </template>
      <template v-else-if="candidates.length">
        {{ candidates.length }} {{ candidates.length === 1 ? "commander" : "commanders" }}
      </template>
      <template v-else-if="search">No commanders match.</template>
      <template v-else>You don't own any commander yet.</template>
    </div>

    <p v-if="notLegal" class="text-xs text-neutral-500">
      Not legal in Commander, so never in a deck: {{ notLegal }}.
    </p>

    <div
      v-if="shown.length"
      class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3"
    >
      <button
        v-for="c in shown"
        :key="c.name"
        type="button"
        :disabled="picking !== null"
        class="relative text-left rounded-lg overflow-hidden border border-neutral-800 hover:border-emerald-500 transition-colors bg-neutral-900 disabled:opacity-40 disabled:cursor-not-allowed flex flex-col"
        @click="pick(c)"
      >
        <CardImage
          :name="c.name"
          :scryfall-id="collection.getOwned(c.name)?.scryfallId || c.id"
          size="normal"
          hover-preview
        />
        <span
          v-if="c.commanderRank !== UNRANKED"
          class="absolute top-1 right-1 px-1.5 py-0.5 rounded-sm bg-black/80 text-amber-300 text-[10px] font-semibold tabular-nums shadow-sm ring-1 ring-black/40"
          title="EDHREC commander rank"
        >
          #{{ c.commanderRank?.toLocaleString() }}
        </span>
        <div class="p-2 space-y-1.5 w-full">
          <div class="font-medium text-sm truncate">{{ c.name }}</div>
          <template v-if="shares.get(c.name)">
            <div class="h-1.5 rounded-full bg-neutral-800 overflow-hidden" aria-hidden="true">
              <div
                class="h-full bg-emerald-500"
                :style="{ width: `${(shares.get(c.name)!.owned / shares.get(c.name)!.total) * 100}%` }"
              />
            </div>
            <div class="text-xs text-neutral-300">
              You own
              <span class="font-semibold text-emerald-300 tabular-nums">{{ shares.get(c.name)!.owned }}</span>
              of {{ shares.get(c.name)!.total }}
            </div>
          </template>
          <div v-else class="text-xs text-neutral-500">
            {{ shares.has(c.name) ? "No average deck yet" : comparing ? "Counting…" : "Not counted" }}
          </div>
          <div class="flex items-center justify-between gap-2">
            <div class="flex gap-1">
              <span
                v-for="color in c.colors.length ? c.colors : ['C']"
                :key="color"
                :class="`mana-${color}`"
                class="w-4 h-4 rounded-full inline-flex items-center justify-center text-[10px] font-bold"
              >{{ color }}</span>
            </div>
            <span
              v-if="scope === 'all' && collection.isOwned(c.name)"
              class="text-[10px] text-emerald-300"
            >
              In your collection
            </span>
          </div>
        </div>
      </button>
    </div>

    <button
      v-if="candidates.length > shown.length"
      type="button"
      class="px-4 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 disabled:opacity-50 text-sm font-semibold"
      :disabled="comparing"
      @click="limit += BATCH"
    >
      Show {{ Math.min(BATCH, candidates.length - shown.length) }} more
    </button>

    <DeckBuildingOverlay
      :show="picking !== null"
      :commander-name="picking?.name ?? ''"
      :commander-scryfall-id="picking?.id"
    />
  </div>
</template>
