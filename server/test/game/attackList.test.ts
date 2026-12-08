import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CharacterSheet, ReferenceEntry } from "@shadow-run/shared";
import { Catalog, Reference, weaponFromEntry, type ReferenceSource } from "../../src/reference/index.js";
import { scriptedD6 } from "../../src/rules/index.js";
import { newSession, party, toolRunner } from "../helpers.js";

const entry = (over: Partial<ReferenceEntry> = {}): ReferenceEntry => ({
  id: "item-ares-predator-vi", kind: "item", category: "weapon", name: "Ares Predator VI", text: "A heavy pistol.",
  stats: { damageValue: "3P", modes: "SA/BF", attackRatings: "10/10/8/-/-", availability: "2(L)", cost: "750¥" },
  source: { kind: "book", ref: "Core, PDF page 254" }, confirmed: true, added: "t", ...over,
});
const none: ReferenceSource = { search: async () => null };

describe("reading a weapon from a list entry", () => {
  it("reads the Damage Value as a number and physical or stun, with or without a mark after it", () => {
    for (const [dv, value, type] of [["3P", 3, "physical"], ["4P(f)", 4, "physical"], ["5S(e)", 5, "stun"], ["10 P", 10, "physical"], ["6s", 6, "stun"]] as const) {
      expect(weaponFromEntry(entry({ stats: { damageValue: dv } }))).toMatchObject({ damageValue: value, damageType: type });
    }
  });
  it("reads a plain number with the damage type beside it, physical when none is given", () => {
    expect(weaponFromEntry(entry({ stats: { damageValue: 5, damageType: "stun" } }))).toMatchObject({ damageValue: 5, damageType: "stun" });
    expect(weaponFromEntry(entry({ stats: { dv: "4" } }))).toMatchObject({ damageValue: 4, damageType: "physical" });
  });
  it("says why a Damage Value cannot be used: none, not a number, or a strength-based one", () => {
    expect(weaponFromEntry(entry({ stats: { cost: "750¥" } }))).toMatchObject({ problem: expect.stringContaining('(it says "nothing")') });
    expect(weaponFromEntry(entry({ stats: undefined }))).toHaveProperty("problem");
    expect(weaponFromEntry(entry({ stats: { damageValue: "(STR+2)P" } }))).toMatchObject({ problem: expect.stringContaining('"(STR+2)P"') });
    expect(weaponFromEntry(entry({ stats: { damageValue: "P" } }))).toHaveProperty("problem");
  });
  it("reads the Attack Rating of each band, a dash as out of reach, and a single number as close only", () => {
    expect((weaponFromEntry(entry()) as { ratings: object }).ratings).toEqual({ close: 10, near: 10, medium: 8, far: null, extreme: null });
    expect((weaponFromEntry(entry({ stats: { damageValue: "4P", attackRatings: "9/—/6/—/—" } })) as { ratings: object }).ratings).toEqual({ close: 9, near: null, medium: 6, far: null, extreme: null });
    expect((weaponFromEntry(entry({ stats: { damageValue: "4P", attackRating: "9" } })) as { ratings: object }).ratings).toEqual({ close: 9, near: null, medium: null, far: null, extreme: null });
  });
  it("gives a weapon no reach at all when its ratings are missing or not numbers", () => {
    const nothing = { close: null, near: null, medium: null, far: null, extreme: null };
    expect((weaponFromEntry(entry({ stats: { damageValue: "3P" } })) as { ratings: object }).ratings).toEqual(nothing);
    expect((weaponFromEntry(entry({ stats: { damageValue: "3P", attackRatings: "10/x/8" } })) as { ratings: object }).ratings).toEqual(nothing);
    expect((weaponFromEntry(entry({ stats: { damageValue: "3P", attackRatings: "1/2/3/4/5/6" } })) as { ratings: object }).ratings).toEqual(nothing);
  });
});

async function setup(entries: ReferenceEntry[] = [entry()]) {
  const dir = await mkdtemp(join(tmpdir(), "sr-weapon-"));
  const file = join(dir, "entries.json");
  await writeFile(file, JSON.stringify({ version: 1, entries }));
  const catalog = new Catalog(file);
  return { catalog, reference: new Reference({ catalog, books: none }), file };
}

describe("finding a weapon in the list", () => {
  it("finds it by its exact name whatever the capitals, by a name that is all in only one entry's, and by an id", async () => {
    const { reference } = await setup([entry(), entry({ id: "item-colt", name: "Colt America L36", stats: { damageValue: "3P" } })]);
    expect(await reference.weapon("ARES PREDATOR VI")).toMatchObject({ damageValue: 3 });
    expect(await reference.weapon("Predator VI")).toMatchObject({ entry: { name: "Ares Predator VI" } });
    expect(await reference.weapon("whatever my sheet says", "item-colt")).toMatchObject({ entry: { name: "Colt America L36" } });
  });
  it("finds nothing for a name that is in two entries or none, for an entry that is not an item, and for nothing", async () => {
    const { reference } = await setup([entry(), entry({ id: "item-predator-v", name: "Ares Predator V" }), entry({ id: "spell-x", kind: "spell", name: "Fireball" })]);
    expect(await reference.weapon("Predator")).toBeNull();
    expect(await reference.weapon("Colt")).toBeNull();
    expect(await reference.weapon("Fireball")).toBeNull();
    expect(await reference.weapon("")).toBeNull();
  });
  it("does not take an item with no Damage Value for a weapon by part of its name", async () => {
    const { reference } = await setup([entry({ id: "item-holster", name: "Predator holster", stats: { cost: "50¥" } }), entry()]);
    expect(await reference.weapon("Predator")).toMatchObject({ entry: { name: "Ares Predator VI" } });
  });
  it("says what is wrong when the entry gives no usable damage, and finds nothing when the list cannot be read", async () => {
    const bad = await setup([entry({ stats: { damageValue: "(STR)P" } })]);
    expect(await bad.reference.weapon("Ares Predator VI")).toHaveProperty("problem");
    const { file, reference } = await setup();
    await writeFile(file, "{ not json");
    expect(await reference.weapon("Ares Predator VI")).toBeNull();
  });
});

const kiraShot = (over: object = {}) => ({
  label: "Kira shoots the ganger", attacker: { kind: "pc", id: "kira" }, defender: { kind: "npc", id: "g1", name: "Ganger", body: 3, willpower: 3 },
  weapon: { name: "Ares Predator VI" }, range: "close", attackPool: { total: 6, breakdown: "Agility 5 + Firearms 1" }, defensePool: { total: 4, breakdown: "Reaction 2 + Intuition 2" },
  defenseRating: 4, stakes: "A ganger on the stairs.", ...over,
});
const gangerShot = (over: object = {}) => ({
  label: "Ganger shoots the thug", attacker: { kind: "npc", id: "g1", name: "Ganger", body: 3, willpower: 3 }, defender: { kind: "npc", id: "t1", name: "Thug", body: 2, willpower: 2 },
  weapon: { name: "Ares Predator VI" }, range: "near", attackPool: { total: 5, breakdown: "a pool" }, defensePool: { total: 3, breakdown: "a pool" },
  defenseRating: 4, stakes: "A brawl.", ...over,
});

async function game(reference: Reference | undefined, sheets: CharacterSheet[] = party) {
  const runner = toolRunner();
  const made = await newSession(runner.driver, { d6: scriptedD6([6, 6, 5, 3, 3, 3, 3, 3, 3, 3]), party: sheets, ...(reference && { reference }) });
  return { ...made, attack: (input: unknown) => runner.run(made.session, (ctx) => ctx.tools.attack(input)) };
}

describe("an attack with a weapon from the list", () => {
  it("takes the Damage Value and the Attack Rating at the range from the list, and tells the GM what it used", async () => {
    const { reference } = await setup();
    const t = await game(reference);
    const reply = await t.attack(gangerShot());
    expect(reply.ok).toBe(true);
    expect(reply.text.split("\n")[0]).toBe("Used the table's list for Ares Predator VI: Damage Value 3P. Attack Rating 10 at near range.");
    expect(reply.text).toContain("Ares Predator VI (3P)");
  });

  it("ignores the numbers the GM types for it, and says so when they differ", async () => {
    const { reference } = await setup();
    const t = await game(reference);
    const reply = await t.attack(gangerShot({ weapon: { name: "Ares Predator VI", damageValue: 9, damageType: "stun" } }));
    expect(reply.text.split("\n")[0]).toContain("Damage Value 3P, not the 9S you gave.");
    expect(reply.text).toContain("Ares Predator VI (3P)");
    expect(reply.text.split("\n").slice(1).join("\n")).not.toContain("9S");
    const same = await (await game(reference)).attack(gangerShot({ weapon: { name: "Ares Predator VI", damageValue: 3, damageType: "physical" } }));
    expect(same.text.split("\n")[0]).not.toContain("you gave");
  });

  it("refuses a shot the weapon cannot reach, naming the ranges it can", async () => {
    const { reference } = await setup();
    const reply = await (await game(reference)).attack(gangerShot({ range: "far" }));
    expect(reply).toEqual({ ok: false, text: "Ares Predator VI has no Attack Rating at far range, so it cannot reach that far. It reaches close, near, medium." });
  });

  it("asks for the range when there is none and no Attack Rating, and takes a typed Attack Rating when there is no range", async () => {
    const { reference } = await setup();
    const t = await game(reference);
    const asked = await t.attack(gangerShot({ range: undefined }));
    expect(asked).toEqual({ ok: false, text: "Say the range of the shot (close, near, medium) so the Attack Rating can be taken from the list for Ares Predator VI, or give attackRating yourself." });
    const typed = await (await game(reference)).attack(gangerShot({ range: undefined, attackRating: 7 }));
    expect(typed.ok).toBe(true);
  });

  it("uses the list's numbers for a player character's attack too, and the Attack Rating it gives goes to the Edge a stronger side gets", async () => {
    const { reference } = await setup();
    const t = await game(reference);
    const reply = await t.attack(kiraShot());
    expect(reply.ok).toBe(true);
    expect(reply.text.split("\n")[0]).toBe("Used the table's list for Ares Predator VI: Damage Value 3P. Attack Rating 10 at close range.");
    expect(t.session.snapshot().pendingRolls[0]!.attack?.weapon).toEqual({ name: "Ares Predator VI", damageValue: 3, damageType: "physical" });
  });

  it("warns the GM that an entry from the web, or read from a book without being checked, is not confirmed", async () => {
    const cases: Array<[ReferenceEntry["source"], string]> = [[{ kind: "web" }, "from the web"], [{ kind: "book", ref: "Core, PDF page 1" }, "read from a book by the game"]];
    for (const [source, words] of cases) {
      const { reference } = await setup([entry({ confirmed: false, source })]);
      const reply = await (await game(reference)).attack(gangerShot());
      expect(reply.text.split("\n")[0]).toContain(`(that entry is not yet confirmed, ${words}).`);
    }
  });
});

describe("an attack with a weapon the list does not have", () => {
  it("still uses the numbers the GM gives, as before, and needs an Attack Rating from it", async () => {
    const { reference } = await setup();
    const t = await game(reference);
    const typed = { name: "Bike chain", damageValue: 4, damageType: "physical" };
    const reply = await t.attack(gangerShot({ weapon: typed, range: undefined, attackRating: 6 }));
    expect(reply.ok).toBe(true);
    expect(reply.text).not.toContain("Used the table's list");
    expect(reply.text).toContain("Bike chain (4P)");
    expect(await (await game(reference)).attack(gangerShot({ weapon: typed, range: "close", attackRating: undefined }))).toEqual({ ok: false, text: 'Give the attacker\'s attackRating: there is no entry in the table\'s list to take it from for "Bike chain".' });
  });

  it("refuses a weapon with no numbers that is not in the list, saying how to find or add it", async () => {
    const { reference } = await setup();
    const reply = await (await game(reference)).attack(gangerShot({ weapon: { name: "Ruger Super Warhawk" } }));
    expect(reply).toEqual({ ok: false, text: '"Ruger Super Warhawk" is not in the table\'s list. Look it up with lookup_reference, or give its damageValue and damageType (and add it with add_reference so it is the same next time).' });
  });

  it("works as it did when the game has no list at all", async () => {
    const t = await game(undefined);
    const reply = await t.attack(gangerShot({ weapon: { name: "Bike chain", damageValue: 4, damageType: "physical" }, range: undefined, attackRating: 6 }));
    expect(reply.ok).toBe(true);
    expect((await (await game(undefined)).attack(gangerShot())).ok).toBe(false);
  });

  it("uses the GM's own numbers when the entry has no usable Damage Value, and asks for them when it did not give any", async () => {
    const { reference } = await setup([entry({ stats: { damageValue: "(STR)P" } })]);
    const ok = await (await game(reference)).attack(gangerShot({ weapon: { name: "Ares Predator VI", damageValue: 3, damageType: "physical" }, range: undefined, attackRating: 6 }));
    expect(ok.ok).toBe(true);
    expect(ok.text).not.toContain("Used the table's list");
    const asked = await (await game(reference)).attack(gangerShot());
    expect(asked.ok).toBe(false);
    expect(asked.text).toContain('(it says "(STR)P")');
    expect(asked.text).toContain("correct the entry with add_reference");
  });
});

describe("a sheet that points at an entry", () => {
  const pointed = (reference: string | undefined): CharacterSheet[] =>
    party.map((s) => (s.id === "kira" ? { ...s, rangedWeapons: [{ name: "My pistol", damage: { value: 2, type: "physical" as const }, ...(reference && { reference })}] } : s));

  it("makes an attack with the sheet's weapon use the entry it points at, whatever the weapon is called", async () => {
    const { reference } = await setup([entry(), entry({ id: "item-colt", name: "Colt America L36", stats: { damageValue: "4P", attackRatings: "8/9/7/-/-" } })]);
    const t = await game(reference, pointed("item-colt"));
    const reply = await t.attack(kiraShot({ weapon: { name: "My pistol" } }));
    expect(reply.text.split("\n")[0]).toBe("Used the table's list for Colt America L36: Damage Value 4P. Attack Rating 8 at close range.");
    expect(t.session.snapshot().pendingRolls[0]!.attack?.weapon.name).toBe("Colt America L36");
  });

  it("may point at an entry by its name, and falls back to the weapon's own name when the sheet points at nothing", async () => {
    const { reference } = await setup();
    const byName = await game(reference, pointed("Ares Predator VI"));
    expect((await byName.attack(kiraShot({ weapon: { name: "My pistol" } }))).text).toContain("Ares Predator VI");
    const nothing = await game(reference, pointed(undefined));
    expect((await nothing.attack(kiraShot({ weapon: { name: "My pistol" } }))).ok).toBe(false);
    const stale = await game(reference, pointed("item-gone"));
    expect((await stale.attack(kiraShot({ weapon: { name: "My pistol" } }))).ok).toBe(false);
  });

  it("is shown to the GM in the character's description", async () => {
    const { describeCharacter } = await import("../../src/game/sheetText.js");
    expect(describeCharacter(pointed("item-colt")[0]!)).toContain("My pistol DV 2P, the table's list entry item-colt");
    expect(describeCharacter(pointed(undefined)[0]!)).not.toContain("the table's list entry");
  });
});
