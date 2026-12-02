import { z } from "zod";

/** What a reference entry is about. `item` covers weapons, armor and gear (name the sort in `category`). */
export const ReferenceKind = z.enum(["item", "spell", "vehicle", "rule", "place", "faction", "person", "other"]);
export type ReferenceKind = z.infer<typeof ReferenceKind>;

/** Where an entry came from: the rulebooks, the web, or the GM (or the owner) at the table. */
export const ReferenceSource = z.object({
  kind: z.enum(["book", "web", "gm"]),
  /** A book and page, or the address of a web page. */
  ref: z.string().max(300).optional(),
});
export type ReferenceSource = z.infer<typeof ReferenceSource>;

/** Numbers and short words, such as { damageValue: 5, damageType: "physical", availability: "4R", cost: "1,000¥" }. */
const Stats = z.record(z.string().max(40), z.union([z.string().max(80), z.number()])).refine((s) => Object.keys(s).length <= 16, "At most 16 stats");

/** The parts of an entry that whoever writes it supplies. */
export const NewReferenceEntry = z.object({
  kind: ReferenceKind,
  /** A sort within the kind: weapon, armor, cyberware, drone, program... */
  category: z.string().trim().min(1).max(40).optional(),
  name: z.string().trim().min(1).max(80),
  text: z.string().trim().min(1).max(600),
  stats: Stats.optional(),
});
export type NewReferenceEntry = z.infer<typeof NewReferenceEntry>;

/** One entry in the table's reference list. */
export const ReferenceEntry = NewReferenceEntry.extend({
  id: z.string().min(1).max(120),
  source: ReferenceSource,
  /** False for what came from the web, which may be wrong or for another edition, until the owner says it is right. */
  confirmed: z.boolean(),
  added: z.string().max(40),
});
export type ReferenceEntry = z.infer<typeof ReferenceEntry>;

/** A question for the table's reference: the rulebooks and the list of gear, spells, places and more. */
export const LookupReferenceInput = z.object({
  /** One to three wordings of the same question; the books are searched by their words, so a second wording in the book's terms helps. */
  queries: z.array(z.string().trim().min(2).max(200)).min(1).max(3),
  kind: ReferenceKind.optional(),
  /** Look on the web if the list has no entry of that name. Only when the rulebooks and the list do not have it. */
  web: z.boolean().optional(),
});
export type LookupReferenceInput = z.infer<typeof LookupReferenceInput>;

export const AddReferenceInput = NewReferenceEntry;
export type AddReferenceInput = NewReferenceEntry;
