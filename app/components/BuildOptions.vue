<script setup lang="ts">
import { ref, watch } from "vue";
import { useDeckStore } from "~/stores/deck";
import { LAND_RANGE, NO_MANA_LIMIT } from "~/utils/deck-builder";

const deck = useDeckStore();
const rules = ref({ ...deck.rules });
watch(
  () => deck.rules,
  (r) => {
    rules.value = { ...r };
  },
);

function clear() {
  if (confirm("Remove every card except the commander?")) deck.removeAllNonCommander();
}
</script>

<template>
  <details class="rounded-xl bg-neutral-900 border border-neutral-800">
    <summary class="px-4 py-3 text-sm font-semibold cursor-pointer">Options</summary>
    <div class="px-4 pb-4 space-y-4">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-8 text-sm">
        <label class="block space-y-1">
          <span class="flex justify-between">
            <span>Lands</span>
            <span class="font-semibold tabular-nums">{{ rules.landTarget }}</span>
          </span>
          <input
            v-model.number="rules.landTarget"
            type="range"
            :min="LAND_RANGE.min"
            :max="LAND_RANGE.max"
            class="w-full accent-emerald-500"
          />
        </label>
        <label class="block space-y-1">
          <span class="flex justify-between">
            <span>Highest mana value</span>
            <span class="font-semibold tabular-nums">
              {{ rules.maxManaValue >= NO_MANA_LIMIT ? "No limit" : rules.maxManaValue }}
            </span>
          </span>
          <input
            v-model.number="rules.maxManaValue"
            type="range"
            min="1"
            :max="NO_MANA_LIMIT"
            class="w-full accent-emerald-500"
          />
        </label>
      </div>
      <div class="flex flex-wrap items-center gap-2 text-sm">
        <button
          type="button"
          class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 font-semibold"
          :disabled="!deck.edhrec"
          @click="deck.build({ ...rules })"
        >
          Rebuild deck
        </button>
        <button
          type="button"
          class="px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700"
          @click="clear"
        >
          Clear deck
        </button>
        <span class="text-xs text-neutral-500">
          Cards you added by hand stay when you rebuild, and the ones you removed don't come back.
        </span>
      </div>
    </div>
  </details>
</template>
