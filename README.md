# BulkBrew

**Turn your bulk cards into Commander decks.**

BulkBrew reads your MTG card collection and builds a Commander deck out of it.
It starts from [EDHREC](https://edhrec.com)'s average deck for the commander, puts in
the cards you own, and for each missing one lets you choose: **Fill** the slot with a
card from your bulk and play today, or **Buy** the card.

---

## Features

- **Collection import** — the CSV of ManaBox, Moxfield, Archidekt, Deckbox, Dragon
  Shield or TCGplayer, or any plain-text list like `1 Sol Ring`. A new list can be added
  to the collection or replace it. Lines that aren't recognized are listed, then you go
  straight to the commanders.
- **Commanders** (`/commander`) — how much of each deck you already own: "You own 31
  of 79" counts the cards of EDHREC's average deck, without the basic lands, and the
  most complete decks come first. Look at your own commanders or at every card that
  can be one, and search by name. Commanders are compared 24 at a time, from the most
  popular.
- **Fill or Buy** (`/build`) — the deck opens with the recommended cards you own.
  The missing ones are slots, grouped by job (ramp, card draw, removal, lands…):
  - **Fill** puts in the closest card you own, marked as a *good substitute* when it
    does the same job and as a *filler* when it's only playable. When nothing fits,
    the slot stays empty and you see it.
  - **Buy** shows the ideal card with its price and how many decks play it, plus a
    shopping list to copy.
  - Mix them: switch single slots, or buy only the 10 most useful cards.
- **Options** — number of lands and highest mana value. Rebuilding keeps the cards you
  added by hand and leaves out the ones you removed.
- **Recommendations tab** — collapsible EDHREC categories, per-card *owned/missing*
  and *in-deck* badges, one click to add or remove a card. In a full deck, a card you
  add takes the place of the least useful slot.
- **Stats** — deck-size progress ring, type counts, functional roles next to those of
  the average deck, mana curve histogram, color-identity source bar.
- **Export** — one-click `Copy decklist`: plain text with one `1 Sol Ring` per line and
  `//` comments between the card types.
- **Sessions** — auto-saved to IndexedDB, reloadable from the homepage.
- **Offline support (PWA)** — service worker precaches the app shell and
  caches the card images you've seen, up to 5,000 (`cards.scryfall.io` URLs
  are content-addressed and never change). Open a saved deck on a plane and
  the commander tile, deck list and card art all render. New builds surface
  a non-blocking "Reload" toast — no surprise refreshes mid-session.

## Stack

- **[Nuxt 4](https://nuxt.com)** + **Vue 3** with `<script setup>` and
  TypeScript strict mode throughout
- **[Pinia](https://pinia.vuejs.org)** for state
- **[Tailwind CSS 4](https://tailwindcss.com)** with a custom muted-teal /
  tangerine / shadow-grey palette
- **[Cinzel](https://fonts.google.com/specimen/Cinzel)** (Google Fonts) for
  the wordmark
- **[@vite-pwa/nuxt](https://vite-pwa-org.netlify.app/frameworks/nuxt)**
  (Workbox) for the service worker, offline shell, and runtime caching
- **[Biome](https://biomejs.dev)** for lint + format

**Card data**: `scripts/build-cards.mjs` runs before `dev` and `build` and makes
`app/assets/cards.json` (about 1.4 MB compressed): every card legal in Commander,
with its type, mana value, colors and roles from Scryfall's
[bulk files](https://scryfall.com/docs/api/bulk-data), plus the EDHREC rank of the
commanders. The file is not in the repo and is as old as the last deploy.

**Calls from the browser**: the commanders page asks EDHREC for one average deck per
commander shown, at most 24 at a time, and keeps them for a day. Opening a new deck takes two EDHREC pages (recommendations
and average deck) and one Scryfall request for today's prices. Scryfall also answers for
cards released after the last deploy and for the exact printings of a Moxfield export.
Prices are never stored. Two layers of caching:

- **App layer** — IndexedDB via `app/utils/storage.ts`: EDHREC pages and
  average decks 1 day. Opportunistic sweep evicts entries older than 30 days.
- **Network layer** — service worker (Workbox): the app and the card file are
  precached, `cards.scryfall.io` images are CacheFirst 365 days,
  `json.edhrec.com/pages` NetworkFirst with 3s timeout + 1-day cache fallback.

**Hosting**: pure static site. Deployed to Vercel's hobby tier (free) — no
serverless functions, no server runtime. Your collection, sessions and both
cache layers all live in your browser.

## Quick start

Requirements: Node 22 (≥ 22.22.3), 24 (≥ 24.15) or 26+, and `npm`.

```bash
npm install
npm run dev
```

Opens on `http://localhost:3000`. On first load the collection is empty —
import yours from the homepage. The first run downloads the card data, which takes
a few seconds. After that it is downloaded again only when it is over a day old:
delete `app/assets/cards.json` to force it.

Build for production (Vercel-compatible static output):

```bash
npm run build
# Emits .vercel/output/static/ — pure static files, no functions.
```

Preview the built bundle locally with any static server, e.g.:

```bash
npx serve .vercel/output/static
```

## Deployment

The repo deploys to Vercel with zero config:

1. Connect this GitHub repo in the Vercel dashboard.
2. Vercel auto-detects Nuxt, runs `npm run build` (which downloads fresh card
   data), and serves `.vercel/output/static/` from the CDN.
3. No environment variables are required.

Because there are no serverless functions or server runtime, the project
fits inside Vercel's **hobby (free) tier** indefinitely, even under heavy
traffic — only CDN bandwidth counts, and the bundle is small.

## Configuration

There is no runtime config — everything runs in the browser. The only
persisted state lives in IndexedDB on your device.

## How a deck is built

`app/utils/deck-builder.ts` is a pure function, so changing an option rebuilds the deck
instantly and without requests:

1. **The ideal deck** is EDHREC's average deck for the commander, fitted to the number
   of lands and to the highest mana value. Without an average deck, it comes from the
   recommendations and the type counts on the commander's page.
2. **Cards you own** go in. Then other owned cards that EDHREC recommends for the
   commander replace missing ones when they do a similar job (same role, same type,
   close mana value, and how many decks play them).
3. **What is still missing becomes a slot**, with the ideal card to buy and the closest
   card in your collection. A substitute is *good* when it shares a role with the ideal
   card, or its creature type when the deck is built around that type.
4. **Basic lands** follow the proportions of the average deck. They are always
   available: the page only tells you how many aren't in your list.

The roles come from the community tags of [Scryfall Tagger](https://tagger.scryfall.com):
`ramp`, `draw`, `spot-removal` and `counterspell` (removal), `sweeper` (wipe), each
with the tags below it. Cards newer than the card file have no roles until the next
deploy.

## Known limitations

- **Commander theme detection isn't implemented yet** (EDHREC's `panels.taglinks`
  is the planned signal, see roadmap).
- **Partner / Background commander pairs aren't supported** — single commanders only
  for now.
- **The most complete deck is the best of the commanders compared so far**, not of all
  of them: comparing thousands would take as many requests to EDHREC. "Show 24 more"
  goes on with the next ones.
- **Prices are those of one printing**, in euros (Cardmarket) or, for browsers in US
  English, in dollars (TCGplayer). Other printings may cost less.
- **Decks with many copies of one card** (Rat Colony, Dragon's Approach…) are built
  with a single copy.
- **No retries with true backoff** on external APIs — `$fetch`'s `retry: 1`
  plus a short delay is "try twice, fail fast". A circuit breaker stops
  Scryfall batches after 2 consecutive failures (CORS-less 429s prevent
  reading `Retry-After`).
- **Single user** — no auth, sessions live in browser IndexedDB. Fine for
  personal use; not production.

## Roadmap

- [ ] Commander-theme awareness via `/commanders/<cmdr>/<theme>.json`
- [ ] Theme-scoped deckbuilding (choose Korvold+Treasure vs Korvold+Aristocrats)
- [ ] Partner / Background pair support
- [ ] Retries with exponential backoff against Scryfall/EDHREC
- [ ] "Refresh data" button to bust both IndexedDB and service-worker caches
      for a single commander before TTL expiry

## License

[MIT](LICENSE) © Andrea Giulianini. Use it, change it, share it.

## Credits

- MTG card data from [Scryfall](https://scryfall.com).
- Commander recommendations from [EDHREC](https://edhrec.com).
- Icons / emoji from system font.

BulkBrew is unofficial Fan Content permitted under the
[Fan Content Policy](https://company.wizards.com/en/legal/fancontentpolicy). Not
approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the
Coast. ©Wizards of the Coast LLC.

Built with 🍺 for keeping Commander brewing cheap.
