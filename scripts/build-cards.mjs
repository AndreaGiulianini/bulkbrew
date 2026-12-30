// Makes app/assets/cards.json, the card data of the whole app: one download instead
// of dozens of Scryfall requests per visitor. Runs before `dev` and `build`, so
// every deploy has fresh data. The cards come from Scryfall's bulk files, which
// have no rate limit, the popularity of commanders from EDHREC.

import { mkdir, stat, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { frontFaceName, toCard, toRow } from "../shared/card.ts";

const OUTPUT = new URL("../app/assets/cards.json", import.meta.url);
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const HEADERS = { "User-Agent": "commander-deck-builder/1.0", Accept: "*/*" };

// Community tags from Scryfall Tagger. A tag also covers the tags below it.
const ROLE_TAGS = {
  ramp: ["ramp"],
  draw: ["draw"],
  removal: ["spot-removal"],
  wipe: ["sweeper"],
  counterspell: ["counterspell"],
};
// Path to Exile and the like give the land to the opponent
const NOT_RAMP = "donate-rampant-growth";

// 100 commanders per page. The rest have too few decks for the order to matter.
const RANK_PAGES = 20;

async function get(url) {
  const response = await fetch(url, { headers: HEADERS });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response;
}

async function* readBulkFile(files, type) {
  const url = files.find((f) => f.type === type)?.jsonl_download_uri;
  if (!url) throw new Error(`Scryfall has no "${type}" bulk file`);
  const { body } = await get(url);
  const lines = createInterface({ input: Readable.fromWeb(body).pipe(createGunzip()) });
  for await (const line of lines) if (line) yield JSON.parse(line);
}

async function readRoles(files) {
  const tags = new Map();
  const idBySlug = new Map();
  for await (const tag of readBulkFile(files, "oracle_tags")) {
    tags.set(tag.id, tag);
    idBySlug.set(tag.slug, tag.id);
  }
  const rolesByCard = new Map();
  for (const [role, slugs] of Object.entries(ROLE_TAGS)) {
    const queue = slugs.map((slug) => {
      if (!idBySlug.has(slug)) throw new Error(`Scryfall Tagger has no "${slug}" tag`);
      return idBySlug.get(slug);
    });
    const seen = new Set();
    for (const id of queue) {
      if (seen.has(id)) continue;
      seen.add(id);
      const tag = tags.get(id);
      if (!tag) continue;
      queue.push(...tag.child_ids);
      for (const { oracle_id } of tag.taggings) {
        const roles = rolesByCard.get(oracle_id) ?? new Set();
        rolesByCard.set(oracle_id, roles.add(role));
      }
    }
  }
  for (const { oracle_id } of tags.get(idBySlug.get(NOT_RAMP))?.taggings ?? []) {
    rolesByCard.get(oracle_id)?.delete("ramp");
  }
  return rolesByCard;
}

async function readCommanderRanks() {
  const ranks = new Map();
  let page = "commanders/year.json";
  for (let i = 0; i < RANK_PAGES && page; i++) {
    const data = await (await get(`https://json.edhrec.com/pages/${page}`)).json();
    // The first page has the shape of the site's page, the next ones only the list
    const list = data.container?.json_dict.cardlists[0] ?? data;
    for (const { name, rank } of list.cardviews) ranks.set(name, rank);
    page = list.more;
  }
  return ranks;
}

// The back of two melded cards: Scryfall lists it as a card, but nobody owns one
function isMeldResult(raw) {
  return raw.all_parts?.some((p) => p.id === raw.id && p.component === "meld_result") ?? false;
}

async function build() {
  const { data: files } = await (await get("https://api.scryfall.com/bulk-data")).json();
  const [rolesByCard, commanderRanks] = await Promise.all([readRoles(files), readCommanderRanks()]);
  const rows = [];
  for await (const raw of readBulkFile(files, "oracle_cards")) {
    if (raw.legalities.commander !== "legal" || isMeldResult(raw)) continue;
    const card = toCard(raw, [...(rolesByCard.get(raw.oracle_id) ?? [])]);
    if (card.commanderRank !== undefined) {
      card.commanderRank = commanderRanks.get(frontFaceName(card.name)) ?? card.commanderRank;
    }
    rows.push(toRow(card));
  }
  if (rows.length < 30_000) throw new Error(`Only ${rows.length} cards: something is missing`);
  rows.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  await mkdir(new URL(".", OUTPUT), { recursive: true });
  await writeFile(OUTPUT, JSON.stringify(rows));
  console.log(`${rows.length} cards, ${rows.filter((r) => r.length > 8).length} commanders`);
}

const age = await stat(OUTPUT).then(
  (file) => Date.now() - file.mtimeMs,
  () => Number.POSITIVE_INFINITY,
);
if (age > MAX_AGE_MS) await build();
