// Card types as the deck page groups them.

import type { Card } from "~~/shared/card";

export const BASIC_BY_COLOR: Record<string, string> = {
  W: "Plains",
  U: "Island",
  B: "Swamp",
  R: "Mountain",
  G: "Forest",
  C: "Wastes",
};

export function typeGroup(typeLine: string | undefined): string {
  if (!typeLine) return "Other";
  if (/Land/.test(typeLine)) return "Lands";
  if (/Creature/.test(typeLine)) return "Creatures";
  if (/Planeswalker/.test(typeLine)) return "Planeswalkers";
  if (/Instant/.test(typeLine)) return "Instants";
  if (/Sorcery/.test(typeLine)) return "Sorceries";
  if (/Battle/.test(typeLine)) return "Battles";
  if (/Artifact/.test(typeLine)) return "Artifacts";
  if (/Enchantment/.test(typeLine)) return "Enchantments";
  return "Other";
}

export function isLand(card: Card | undefined): boolean {
  return typeGroup(card?.type) === "Lands";
}

export function isBasicLand(card: Card | undefined): boolean {
  return card?.type.startsWith("Basic") ?? false;
}
