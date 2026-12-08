import type { DamageType, ReferenceEntry } from "@shadow-run/shared";

/** The five range bands of the book, closest first: the Attack Rating at each, or null where the weapon cannot reach. */
export const RANGES = ["close", "near", "medium", "far", "extreme"] as const;
export type Range = (typeof RANGES)[number];

/** A weapon as the table's list gives it: what the attack tool needs, read from an entry's stats. */
export interface ListedWeapon {
  entry: ReferenceEntry;
  damageValue: number;
  damageType: DamageType;
  /** The Attack Rating at each range band; null where the list has a dash, or no number, for it. */
  ratings: Record<Range, number | null>;
}

const stat = (entry: ReferenceEntry, pattern: RegExp): string | number | undefined => {
  const key = Object.keys(entry.stats ?? {}).find((k) => pattern.test(k));
  return key === undefined ? undefined : entry.stats![key];
};

/** "3P", "4P(f)" or "5S(e)": the number and whether it is physical or stun; null when it is anything else (such as a strength-based damage). */
function damageOf(entry: ReferenceEntry): { value: number; type: DamageType } | null {
  const raw = stat(entry, /^(damagevalue|damage|dv)$/i);
  if (raw === undefined) return null;
  const text = String(raw).trim();
  const coded = /^(\d{1,2})\s*([PS])\b/i.exec(text);
  if (coded) return { value: Number(coded[1]), type: coded[2]!.toUpperCase() === "S" ? "stun" : "physical" };
  const plain = /^\d{1,2}$/.exec(text);
  if (!plain) return null;
  const type = String(stat(entry, /^damagetype$/i) ?? "physical").trim().toLowerCase();
  return { value: Number(text), type: type.startsWith("s") ? "stun" : "physical" };
}

/** "10/10/8/-/-" as a rating for each band, or a single number as the close rating alone (a melee weapon). */
function ratingsOf(entry: ReferenceEntry): Record<Range, number | null> | null {
  const raw = stat(entry, /^attackratings?$/i);
  if (raw === undefined) return null;
  const parts = String(raw).split("/").map((p) => p.trim());
  if (parts.length === 0 || parts.length > RANGES.length) return null;
  const read = parts.map((p) => (/^\d{1,2}$/.test(p) ? Number(p) : /^[—–-]+$/.test(p) ? null : undefined));
  if (read.some((r) => r === undefined)) return null;
  return Object.fromEntries(RANGES.map((band, i) => [band, read[i] ?? null])) as Record<Range, number | null>;
}

/** Why an entry cannot be used as a weapon, or the weapon it gives. */
export function weaponFromEntry(entry: ReferenceEntry): ListedWeapon | { problem: string } {
  const damage = damageOf(entry);
  if (!damage) return { problem: `the table's list gives no Damage Value for ${entry.name} that is a plain number and P or S (it says ${JSON.stringify(stat(entry, /^(damagevalue|damage|dv)$/i) ?? "nothing")})` };
  return { entry, damageValue: damage.value, damageType: damage.type, ratings: ratingsOf(entry) ?? { close: null, near: null, medium: null, far: null, extreme: null } };
}
