<script setup lang="ts">
import { computed } from "vue";
import { usePricesStore } from "~/stores/prices";
import type { DeckSlot, SlotPick } from "~~/shared/types";

const props = defineProps<{ slot: DeckSlot }>();
const emit = defineEmits<{ pick: [pick: SlotPick] }>();
const prices = usePricesStore();

const isBuy = computed(() => props.slot.pick === "buy");
const card = computed(() => (isBuy.value ? props.slot.ideal : props.slot.owned));
const price = computed(() => {
  const value = prices.get(props.slot.ideal.name);
  if (value !== null) return prices.format(value);
  return prices.loading ? "…" : "No price";
});

const MATCH = {
  good: { label: "Good substitute", class: "text-emerald-400" },
  basic: { label: "Basic land", class: "text-neutral-200" },
  filler: { label: "Filler", class: "text-amber-400" },
} as const;

const PICKS = [
  { pick: "fill", label: "Fill", active: "bg-emerald-600 text-white" },
  { pick: "buy", label: "Buy", active: "bg-amber-600 text-white" },
] as const;
</script>

<template>
  <div
    class="flex items-center gap-3 rounded-md border p-2"
    :class="[
      isBuy ? 'border-amber-700/70 bg-amber-950/20' : 'border-neutral-800 bg-neutral-900',
      !card && 'border-dashed border-neutral-600',
    ]"
  >
    <div class="w-12 shrink-0">
      <CardImage
        v-if="card"
        :key="card.name"
        :name="card.name"
        :scryfall-id="card.scryfallId"
        size="small"
        hover-preview
      />
      <div
        v-else
        class="aspect-488/680 rounded-md border border-dashed border-neutral-600"
        aria-hidden="true"
      />
    </div>
    <div class="flex-1 min-w-0 space-y-1">
      <div class="text-sm font-medium leading-tight line-clamp-2">
        {{ card?.name ?? "Empty slot" }}
      </div>
      <div v-if="isBuy" class="text-xs text-neutral-400">
        <span class="text-amber-300 font-semibold tabular-nums">{{ price }}</span>
        <template v-if="slot.ideal.inclusion">
          · in {{ Math.round(slot.ideal.inclusion * 100) }}% of decks
        </template>
      </div>
      <div v-else-if="slot.owned" class="text-xs text-neutral-400 leading-tight">
        <span :class="MATCH[slot.owned.match].class">{{ MATCH[slot.owned.match].label }}</span>
        for {{ slot.ideal.name }}
      </div>
      <div v-else class="text-xs text-neutral-400 leading-tight">
        You own nothing to replace {{ slot.ideal.name }}
      </div>
    </div>
    <div
      class="shrink-0 flex flex-col rounded-md bg-neutral-950 border border-neutral-800 p-0.5 text-xs font-semibold"
      role="group"
      :aria-label="`Fill or buy ${slot.ideal.name}`"
    >
      <button
        v-for="p in PICKS"
        :key="p.pick"
        type="button"
        class="px-3 py-1.5 rounded-sm transition-colors"
        :class="slot.pick === p.pick ? p.active : 'text-neutral-400 hover:text-white'"
        :aria-pressed="slot.pick === p.pick"
        @click="emit('pick', p.pick)"
      >
        {{ p.label }}
      </button>
    </div>
  </div>
</template>
