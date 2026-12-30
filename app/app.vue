<script setup lang="ts">
import { onMounted } from "vue";
import { deleteCaches } from "~/utils/storage";

// Frees the space taken by caches of older versions. Safe to remove after 2027.
//  - "scryfall-images": stored without CORS, which browsers count as about 7 MB
//    per card (see CardImage.vue)
//  - "scryfall-cards-json" and the Scryfall entries of IndexedDB: replaced by the
//    card file (see stores/cards.ts)
//  - "match" entries of IndexedDB: results of the old "Find best fit" page
onMounted(() => {
  if ("caches" in window) {
    void caches.delete("scryfall-images");
    void caches.delete("scryfall-cards-json");
  }
  void deleteCaches("scryfall-");
  void deleteCaches("match:");
});
</script>

<template>
  <div class="min-h-screen">
    <header class="border-b border-neutral-800 bg-neutral-950">
      <div class="max-w-7xl mx-auto px-3 sm:px-4 py-2.5 sm:py-3 flex items-center justify-between gap-3">
        <NuxtLink
          to="/"
          class="shrink-0 font-display font-bold text-xl sm:text-2xl tracking-wide leading-none"
        >
          <span class="text-emerald-400">Bulk</span><span class="text-amber-400">Brew</span>
        </NuxtLink>
        <nav class="flex gap-3 sm:gap-4 text-xs sm:text-sm text-neutral-300">
          <NuxtLink to="/" class="hover:text-white">Sessions</NuxtLink>
          <NuxtLink to="/commander" class="hover:text-white">Commanders</NuxtLink>
          <NuxtLink to="/collection" class="hover:text-white">Collection</NuxtLink>
        </nav>
      </div>
    </header>
    <main class="max-w-7xl mx-auto px-3 sm:px-4 py-4 sm:py-6">
      <NuxtPage />
    </main>
    <footer class="max-w-7xl mx-auto px-3 sm:px-4 py-6 text-xs text-neutral-500 space-y-1">
      <p>
        Card data from <a href="https://scryfall.com" class="underline hover:text-white">Scryfall</a>,
        recommendations from <a href="https://edhrec.com" class="underline hover:text-white">EDHREC</a>.
      </p>
      <p>
        BulkBrew is unofficial Fan Content permitted under the Fan Content Policy. Not
        approved/endorsed by Wizards. Portions of the materials used are property of Wizards of
        the Coast. ©Wizards of the Coast LLC.
      </p>
    </footer>
    <PwaUpdatePrompt />
  </div>
</template>
