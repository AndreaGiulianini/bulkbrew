<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useCardsStore } from "~/stores/cards";
import { useCollectionStore } from "~/stores/collection";
import { useDeckStore } from "~/stores/deck";
import { type Card, UNRANKED } from "~~/shared/card";

const cards = useCardsStore();
const collection = useCollectionStore();
const deck = useDeckStore();
const search = ref("");
const pickingId = ref<string | null>(null);
const pickError = ref<string | null>(null);
const pickingName = ref("");
const pickingScryfallId = ref<string | undefined>(undefined);
const pickStage = ref<"recs" | "build" | "save" | "done">("recs");

const loading = ref(false);
const loadError = ref(false);

onMounted(async () => {
  await collection.load();
  await loadCards();
});

async function loadCards() {
  loading.value = true;
  loadError.value = false;
  try {
    await cards.load(collection.cards.map((c) => c.name));
  } catch {
    loadError.value = true;
  } finally {
    loading.value = false;
  }
}

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  return collection.commanders.filter((c) => c.name.toLowerCase().includes(q));
});

async function pick(c: Card) {
  if (pickingId.value) return;
  pickingId.value = c.id;
  pickingName.value = c.name;
  pickingScryfallId.value = c.id;
  pickStage.value = "recs";
  pickError.value = null;
  try {
    deck.startSession({ name: c.name, scryfallId: c.id, colorIdentity: c.colors });
    await deck.fetchRecs();
    if (!deck.edhrec) throw new Error(deck.error ?? "EDHREC didn't answer.");
    await deck.loadCards();
    pickStage.value = "build";
    deck.autoFillFromCollection();
    pickStage.value = "save";
    await deck.save();
    pickStage.value = "done";
    await navigateTo("/build");
  } catch (err) {
    pickError.value = err instanceof Error ? err.message : String(err);
    pickingId.value = null;
  }
}
</script>

<template>
  <div class="space-y-4">
    <div>
      <h1 class="text-2xl font-bold">Pick a commander</h1>
      <p class="text-neutral-400 text-sm">
        Legendary creatures and other cards from your collection that can be your commander.
      </p>
    </div>

    <div v-if="collection.error" class="text-rose-400">{{ collection.error }}</div>

    <input
      v-model="search"
      type="search"
      placeholder="Search..."
      aria-label="Search commanders"
      class="w-full max-w-md px-3 py-2 rounded-sm bg-neutral-900 border border-neutral-700 focus:outline-hidden focus:border-emerald-500"
    />

    <div class="text-sm text-neutral-400">
      <span v-if="loading">Loading card data…</span>
      <span v-else-if="collection.commanders.length">
        {{ filtered.length }} candidates · ordered by EDHREC commander rank
      </span>
    </div>

    <div v-if="pickError" class="text-rose-400 text-sm">{{ pickError }}</div>

    <div v-if="loadError" class="text-amber-300 text-sm">
      The card data didn't load.
      <button type="button" class="underline hover:text-amber-200" @click="loadCards">
        Try again
      </button>
    </div>

    <div v-else-if="!loading && !filtered.length" class="text-neutral-500 text-sm py-8">
      {{
        collection.commanders.length
          ? "No commanders match."
          : "No commanders in your collection yet."
      }}
    </div>

    <div
      v-else-if="filtered.length"
      class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3"
    >
      <button
        v-for="c in filtered"
        :key="c.id"
        :disabled="pickingId !== null"
        class="relative text-left rounded-lg overflow-hidden border border-neutral-800 hover:border-emerald-500 transition-colors bg-neutral-900 disabled:opacity-40 disabled:cursor-not-allowed"
        @click="pick(c)"
      >
        <CardImage :name="c.name" :scryfall-id="c.id" size="normal" hover-preview />
        <span
          v-if="c.commanderRank !== UNRANKED"
          class="absolute top-1 right-1 px-1.5 py-0.5 rounded-sm bg-black/80 text-amber-300 text-[10px] font-semibold tabular-nums shadow-sm ring-1 ring-black/40"
          title="EDHREC commander rank"
        >
          #{{ c.commanderRank?.toLocaleString() }}
        </span>
        <div class="p-2">
          <div class="font-medium text-sm truncate">{{ c.name }}</div>
          <div class="text-xs text-neutral-500 flex items-center gap-2">
            <span>{{ c.type }}</span>
          </div>
          <div class="text-xs mt-1 flex gap-1">
            <span
              v-for="color in c.colors"
              :key="color"
              :class="`mana-${color}`"
              class="w-4 h-4 rounded-full inline-flex items-center justify-center text-[10px] font-bold"
            >{{ color }}</span>
            <span v-if="!c.colors.length" class="mana-C w-4 h-4 rounded-full inline-flex items-center justify-center text-[10px] font-bold">C</span>
          </div>
        </div>
      </button>
    </div>

    <DeckBuildingOverlay
      :show="pickingId !== null"
      :commander-name="pickingName"
      :commander-scryfall-id="pickingScryfallId"
      :stage="pickStage"
    />
  </div>
</template>
