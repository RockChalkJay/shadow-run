/** The sorts of page the seeder reads, each with its own prompt: what is on it decides what the reader is asked for. */
export const PAGE_TYPES = ["gear", "vehicle", "npc", "setting", "story"] as const;
export type PageType = (typeof PAGE_TYPES)[number];

/** How a type's stats are checked against its page: next to the name (table rows), or anywhere on the page (blocks whose text comes out apart). */
export const STAT_CHECK: Record<PageType, "beside" | "anywhere"> = { gear: "beside", vehicle: "anywhere", npc: "beside", setting: "beside", story: "beside" };

/** Whether an entry read from this sort of page is saved as confirmed. Gear rows are checked name to numbers; the others are not checked well enough. */
export const CONFIRMED: Record<PageType, boolean> = { gear: true, vehicle: false, npc: false, setting: false, story: false };

/** The sorts whose text is the reader's own account (who they are, what a place is, what a run is), so it is checked against the page. */
export const TEXT_CHECKED: ReadonlySet<PageType> = new Set<PageType>(["npc", "setting", "story"]);

/** The edition a book is taken to be when none is named. */
export const DEFAULT_EDITION = "6th Edition";

const RULES = `Use only what the page says, and copy every number exactly as written. A thing you cannot read with confidence is left out, not guessed. Reply [] when the page has none. Reply with ONLY a JSON array, one object for each, and nothing else.`;

/** Edition is a parameter: its name goes into the prompt and the stat examples are told to follow the page's own headings. */
export function promptFor(type: PageType, edition = DEFAULT_EDITION): string {
  const book = `You read one page of a Shadowrun ${edition} book, flattened to plain text,`;
  switch (type) {
    case "gear":
      return `${book} and list the things on it that have stats in a table or a stat block: weapons, armor, gear and accessories, cyberware, bioware, programs, spells, adept powers. Vehicles and drones are not yours; leave them out. Keep the text field to the sort of thing it is ("A heavy pistol.", "Light armor.") and add nothing the page does not say:

[{"kind": "item" | "spell", "category": "weapon" | "armor" | "cyberware" | "spell" | ..., "name": "...", "text": "a short description from the page, or what sort of thing it is if the page says nothing more", "stats": {"damageValue": "3P", "modes": "SA/BF", "attackRatings": "10/10/8/-/-", "ammo": "15(c)", "availability": "2(L)", "cost": "750¥"}}]

The stats above only show the shape. Name each stat as the table's own column heading, in camelCase, whatever the edition's columns are. ${RULES}`;
    case "vehicle":
      return `${book} and list the vehicles and drones on it that have a stat block or a table row: cars, bikes, boats, aircraft, drones. Anything with a Pilot or Handling rating is a vehicle, drone or not; the sort goes in category ("car", "bike", "boat", "aircraft", "drone"). Keep the text field to the sort of thing it is and add nothing the page does not say:

[{"kind": "vehicle", "category": "drone", "name": "...", "text": "a short description from the page, or what sort of thing it is", "stats": {"handling": "4/5", "speed": "3", "acceleration": "2", "body": "4", "armor": "6", "pilot": "3", "sensor": "2", "seats": "1", "availability": "6R", "cost": "5,000¥"}}]

Name each stat as the block's own heading, in camelCase. ${RULES}`;
    case "npc":
      return `${book} and list the non-player characters and creatures on it that have a stat block: grunts, contacts, prime runners, bosses, critters, spirits. Put the stat block in stats, one entry for each number the block gives; where the block abbreviates a heading (B, A, R, S, W, L, I, C, M, DR, CM, ESS), write it out in camelCase (body, agility, reaction, strength, willpower, logic, intuition, charisma, magic, defenseRating, conditionMonitor, essence). Put the skills and gear in text as one short line:

[{"kind": "person", "category": "grunt" | "prime runner" | "boss" | "critter" | "spirit" | ..., "name": "...", "text": "who or what they are, from the page", "stats": {"professionalRating": "3", "body": "4", "agility": "5", "willpower": "3", "initiative": "9+1D6"}}]

${RULES}`;
    case "setting":
      return `${book} and list the places, factions and organizations it describes: cities, districts, corporations, gangs, syndicates, governments. Give each a short text taken from the page, and no stats unless the page lists numbers for it (a corporation's ratings, say):

[{"kind": "place" | "faction", "category": "city" | "district" | "corporation" | "gang" | ..., "name": "...", "text": "one or two sentences from the page"}]

${RULES}`;
    case "story":
      return `${book} and list the adventures, runs and plot hooks on it, one entry for each run or scene-sized hook with a title. Give a synopsis of what the page says, in text, and nothing it leaves unsaid; do not give away more than the page does:

[{"kind": "other", "category": "run" | "hook" | "scene", "name": "the title", "text": "a short synopsis from the page"}]

${RULES}`;
  }
}
