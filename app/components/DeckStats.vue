<script setup lang="ts">
import { computed } from "vue";
import type { CardRole } from "~~/shared/card";
import type { DeckStats } from "~~/shared/types";

const props = defineProps<{
  stats: DeckStats;
  landTarget: number;
  // What EDHREC's average budget deck plays, when there is one
  roleTargets: Record<CardRole, number> | null;
}>();

const curveMax = computed(() => Math.max(1, ...props.stats.curve));
const landColors = computed(() =>
  (["W", "U", "B", "R", "G", "C"] as const)
    .map((color) => ({ color, lands: props.stats.landColors[color] }))
    .filter(({ lands }) => lands > 0),
);

const ALL_ROLES: Array<{ key: CardRole; label: string }> = [
  { key: "ramp", label: "Ramp" },
  { key: "draw", label: "Draw" },
  { key: "removal", label: "Removal" },
  { key: "wipe", label: "Wipes" },
  { key: "counterspell", label: "Counterspells" },
];
// Only blue decks play counterspells
const roles = computed(() =>
  ALL_ROLES.filter(
    ({ key }) => key !== "counterspell" || props.stats.roles[key] || props.roleTargets?.[key],
  ),
);

// The average is a guide, not a rule: only a clear gap deserves a warning
function color(count: number, target: number): string {
  return count >= target * 0.75 ? "text-emerald-400" : "text-amber-400";
}
</script>

<template>
  <div class="space-y-3 text-xs">
    <!-- Type counts -->
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
      <div class="px-2 py-1 rounded-sm bg-neutral-800">
        <div class="text-neutral-500 text-[10px] uppercase">Creatures</div>
        <div class="font-semibold">{{ stats.creatures }}</div>
      </div>
      <div class="px-2 py-1 rounded-sm bg-neutral-800">
        <div class="text-neutral-500 text-[10px] uppercase">Lands</div>
        <div class="font-semibold" :class="stats.lands < landTarget - 2 ? 'text-amber-400' : 'text-emerald-400'">
          {{ stats.lands }}
        </div>
      </div>
      <div class="px-2 py-1 rounded-sm bg-neutral-800">
        <div class="text-neutral-500 text-[10px] uppercase">Spells</div>
        <div class="font-semibold">{{ stats.instants + stats.sorceries }}</div>
      </div>
      <div class="px-2 py-1 rounded-sm bg-neutral-800">
        <div class="text-neutral-500 text-[10px] uppercase">Avg CMC</div>
        <div class="font-semibold tabular-nums">{{ stats.avgCmc.toFixed(1) }}</div>
      </div>
    </div>

    <!-- Secondary -->
    <div class="flex gap-2 flex-wrap text-[11px] text-neutral-400">
      <span v-if="stats.artifacts">{{ stats.artifacts }} artifacts</span>
      <span v-if="stats.enchantments">{{ stats.enchantments }} enchantments</span>
      <span v-if="stats.planeswalkers">{{ stats.planeswalkers }} planeswalkers</span>
      <span v-if="stats.battles">{{ stats.battles }} battles</span>
      <span v-if="stats.other">{{ stats.other }} other</span>
    </div>

    <!-- Functional roles -->
    <div>
      <div class="text-neutral-500 text-[10px] uppercase mb-1">Functional roles</div>
      <div class="flex gap-2 flex-wrap text-[11px]">
        <span
          v-for="r in roles"
          :key="r.key"
          class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm bg-neutral-800"
          :title="roleTargets ? `EDHREC's average budget deck plays ${roleTargets[r.key]}` : undefined"
        >
          <span class="text-neutral-500">{{ r.label }}</span>
          <span
            class="font-semibold tabular-nums"
            :class="color(stats.roles[r.key], roleTargets?.[r.key] ?? 0)"
          >
            {{ stats.roles[r.key] }}<span v-if="roleTargets" class="text-neutral-500">/{{ roleTargets[r.key] }}</span>
          </span>
        </span>
      </div>
    </div>

    <!-- Mana curve -->
    <div>
      <div class="text-neutral-500 text-[10px] uppercase mb-1">Mana curve (non-land)</div>
      <div class="flex items-end gap-1 h-24">
        <div
          v-for="(count, i) in stats.curve"
          :key="i"
          class="flex-1 h-full flex flex-col items-center gap-0.5"
        >
          <div class="flex-1 w-full flex flex-col items-center justify-end">
            <span class="text-[10px] text-neutral-500 tabular-nums">{{ count || "" }}</span>
            <div
              class="w-full bg-emerald-700/70 rounded-t"
              :style="{ height: `${(count / curveMax) * 60}%`, minHeight: count ? '2px' : '0' }"
            />
          </div>
          <span class="text-[10px] text-neutral-400 tabular-nums">
            {{ i === 7 ? "7+" : i }}
          </span>
        </div>
      </div>
    </div>

    <!-- A land that gives two colors counts for both -->
    <div v-if="landColors.length">
      <div class="text-neutral-500 text-[10px] uppercase mb-1">Lands for each color</div>
      <div class="flex h-2 rounded-sm overflow-hidden bg-neutral-800" aria-hidden="true">
        <div
          v-for="{ color, lands } in landColors"
          :key="color"
          :class="`mana-${color}`"
          :style="{ flexGrow: lands }"
        />
      </div>
      <div class="flex gap-2 mt-1 text-[10px] text-neutral-400">
        <span v-for="{ color, lands } in landColors" :key="color">{{ color }} {{ lands }}</span>
      </div>
    </div>
  </div>
</template>
