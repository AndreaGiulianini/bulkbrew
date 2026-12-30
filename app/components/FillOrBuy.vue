<script setup lang="ts">
import { computed, ref } from "vue";
import { useDeckStore } from "~/stores/deck";
import { usePricesStore } from "~/stores/prices";
import type { DeckSlot } from "~~/shared/types";

const MOST_USEFUL = 10;

const deck = useDeckStore();
const prices = usePricesStore();
const copied = ref(false);

const slots = computed(() => deck.session?.slots ?? []);
const allFill = computed(() => !deck.slotsToBuy.length);
const allBuy = computed(() => deck.slotsToBuy.length === slots.value.length);

const fillSummary = computed(() => {
  const count = (match?: string) => slots.value.filter((s) => s.owned?.match === match).length;
  const [good, basic, filler, empty] = [count("good"), count("basic"), count("filler"), count()];
  return [
    good && `${good} good ${good === 1 ? "substitute" : "substitutes"}`,
    basic && `${basic} basic ${basic === 1 ? "land" : "lands"}`,
    filler && `${filler} ${filler === 1 ? "filler" : "fillers"}`,
    empty && `${empty} left empty`,
  ]
    .filter(Boolean)
    .join(", ");
});

function cost(names: string[]): string {
  return prices.loading ? "loading prices…" : prices.total(names);
}
function costOf(list: DeckSlot[]): string {
  return cost(list.map((s) => s.ideal.name));
}

const basics = computed(() =>
  deck.missingBasics.map(({ name, quantity }) => `${quantity} ${name}`).join(", "),
);

async function copyList() {
  await navigator.clipboard.writeText(deck.shoppingList.map((name) => `1 ${name}`).join("\n"));
  copied.value = true;
  setTimeout(() => {
    copied.value = false;
  }, 2000);
}
</script>

<template>
  <section
    class="rounded-xl bg-neutral-900 border border-neutral-800 p-3 md:p-5 space-y-3"
    aria-labelledby="fill-or-buy"
  >
    <div v-if="!slots.length">
      <h2 id="fill-or-buy" class="font-semibold">You own the whole deck</h2>
      <p class="text-sm text-neutral-400">Every slot has a card from your collection.</p>
    </div>
    <template v-else>
      <div>
        <h2 id="fill-or-buy" class="font-semibold">
          {{ slots.length }} open {{ slots.length === 1 ? "slot" : "slots" }}
        </h2>
        <p class="text-sm text-neutral-400">
          Fill them with cards you own and play today, or buy the missing ones. You can choose
          for each card <a href="#open-slots" class="underline hover:text-white">below</a>.
        </p>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <button
          type="button"
          class="text-left rounded-lg border-2 px-4 py-3 transition-colors"
          :class="allFill ? 'border-emerald-500 bg-emerald-950/50' : 'border-neutral-700 hover:border-neutral-500'"
          :aria-pressed="allFill"
          @click="deck.buyMostUseful(0)"
        >
          <div class="font-bold text-emerald-300">Fill</div>
          <div class="text-sm text-neutral-300">
            {{ fillSummary }}
          </div>
        </button>
        <button
          type="button"
          class="text-left rounded-lg border-2 px-4 py-3 transition-colors"
          :class="allBuy ? 'border-amber-500 bg-amber-950/40' : 'border-neutral-700 hover:border-neutral-500'"
          :aria-pressed="allBuy"
          @click="deck.buyMostUseful(slots.length)"
        >
          <div class="font-bold text-amber-300">Buy</div>
          <div class="text-sm text-neutral-300">{{ slots.length }} {{ slots.length === 1 ? "card" : "cards" }}, {{ costOf(slots) }}</div>
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-2 text-sm">
        <button
          v-if="slots.length > MOST_USEFUL"
          type="button"
          class="px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700"
          @click="deck.buyMostUseful(MOST_USEFUL)"
        >
          Buy only the {{ MOST_USEFUL }} most useful, {{ costOf(slots.slice(0, MOST_USEFUL)) }}
        </button>
      </div>
    </template>
    <div v-if="deck.shoppingList.length" class="flex flex-wrap items-center gap-3 text-sm">
      <button
        type="button"
        class="px-3 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-600 text-white font-semibold"
        @click="copyList"
      >
        {{ copied ? "Copied" : "Copy shopping list" }}
      </button>
      <span class="text-neutral-400">
        {{ deck.shoppingList.length }} to buy, {{ cost(deck.shoppingList) }}
      </span>
    </div>
    <p v-if="slots.length" class="text-xs text-neutral-500">
      Prices are for one printing of each card. Others may cost less.
    </p>
    <p v-if="basics" class="text-xs text-neutral-500">
      The deck also uses basic lands that aren't in your list: {{ basics }}.
    </p>
  </section>
</template>
