import { frontFaceName } from "~~/shared/card";

// EDHREC-style slug: lowercase, no diacritics, no punctuation other than
// word-joining hyphens. Must match json.edhrec.com's URL shape, e.g.
//   "Braids, Arisen Nightmare" -> "braids-arisen-nightmare"
//   "Night's Whisper"          -> "nights-whisper"
export function edhrecSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/,/g, "")
    .replace(/'/g, "")
    .replace(/"/g, "")
    .replace(/\//g, " ")
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

// Key to compare card names from different sources. EDHREC lists double-faced
// cards by front face ("Malakir Rebirth"), Scryfall and collection exports use
// the full name ("Malakir Rebirth // Malakir Mire"), and plain-text lists can
// have either one, often without accents.
export function cardKey(name: string): string {
  return frontFaceName(name).trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}
