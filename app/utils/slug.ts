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
// the full name ("Malakir Rebirth // Malakir Mire"), and plain-text lists can have
// either one, "Fire/Ice", curly apostrophes, "Æther" or no accents.
export function cardKey(name: string): string {
  const [front = ""] = name.split("/", 1);
  return front
    .trim()
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/æ/g, "ae")
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
}
