import { mkdir, mkdtemp, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BooksSource, Catalog, describeEntry, Reference, type FoundEntry, type ReferenceFinder, type ReferenceHit, type ReferenceSource } from "../../src/reference/index.js";
import { LoreIndex } from "../../src/game/lore.js";
import { newSession, toolRunner } from "../helpers.js";

const dir = () => mkdtemp(join(tmpdir(), "sr-ref-"));
const PREDATOR = { kind: "item", category: "weapon", name: "Ares Predator VI", text: "A heavy pistol with a reputation.", stats: { damageValue: 5, availability: "5R" } } as const;
const CORE = { book: "Core", pages: ["Characters start a gaming session with Edge points equal to their Edge rank.", "A glitch means something went wrong."] };

async function catalog(entries: unknown[] = []) {
  const d = await dir();
  const file = join(d, "entries.json");
  if (entries.length > 0) await writeFile(file, JSON.stringify({ version: 1, entries }));
  return { c: new Catalog(file), file, d };
}
const books = async (b: object = CORE) => {
  const d = await dir();
  await writeFile(join(d, "core.json"), JSON.stringify(b));
  return { source: new BooksSource(d), d };
};
const noBooks: ReferenceSource = { search: async () => null };
const fixedBooks = (hits: ReferenceHit[]): ReferenceSource => ({ search: async () => hits });

describe("the table's list", () => {
  it("is empty until something is added, and adds an entry with its source, whether it is confirmed, and when", async () => {
    const { c, file } = await catalog();
    expect(await c.all()).toEqual([]);
    const saved = await c.add(PREDATOR, { kind: "gm" }, true, new Date("2026-11-30T10:00:00Z"));
    expect(saved).toMatchObject({ id: "item-ares-predator-vi", ...PREDATOR, source: { kind: "gm" }, confirmed: true, added: "2026-11-30T10:00:00.000Z" });
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ version: 1, entries: [{ name: "Ares Predator VI" }] });
    expect(await c.find("ares predator vi")).toMatchObject({ id: "item-ares-predator-vi" });
  });

  it("replaces the entry of the same name and kind, whatever the capitals, keeping its id and place", async () => {
    const { c } = await catalog();
    await c.add(PREDATOR, { kind: "web", ref: "https://x.test" }, false);
    await c.add({ kind: "item", name: "Fichetti Security 600", text: "A light pistol." }, { kind: "gm" }, true);
    const fixed = await c.add({ ...PREDATOR, name: "ares predator vi", stats: { damageValue: 4 } }, { kind: "gm" }, true);
    expect(fixed).toMatchObject({ id: "item-ares-predator-vi", source: { kind: "gm" }, confirmed: true, stats: { damageValue: 4 } });
    expect((await c.all()).map((e) => e.name)).toEqual(["ares predator vi", "Fichetti Security 600"]);
  });

  it("keeps the id of an entry that is replaced, even one that was given a number to tell it from another", async () => {
    const { c } = await catalog();
    await c.add({ kind: "item", name: "Spirit", text: "A trinket." }, { kind: "gm" }, true);
    await c.add({ kind: "item", name: "Spirit!", text: "Another trinket." }, { kind: "gm" }, true);
    await c.add({ kind: "item", name: "spirit!", text: "Changed." }, { kind: "gm" }, true);
    expect((await c.all()).map((e) => [e.id, e.text])).toEqual([["item-spirit", "A trinket."], ["item-spirit-2", "Changed."]]);
  });

  it("keeps two entries of the same name when they are of different kinds, with ids that differ", async () => {
    const { c } = await catalog();
    await c.add({ kind: "item", name: "Spirit", text: "A trinket." }, { kind: "gm" }, true);
    await c.add({ kind: "other", name: "Spirit", text: "A being." }, { kind: "gm" }, true);
    await c.add({ kind: "item", name: "Spirit!", text: "Another trinket." }, { kind: "gm" }, true);
    expect((await c.all()).map((e) => e.id)).toEqual(["item-spirit", "other-spirit", "item-spirit-2"]);
  });

  it("refuses an entry that is not in the right shape, and writes nothing", async () => {
    const { c, file } = await catalog();
    await expect(c.add({ ...PREDATOR, kind: "gadget" } as never, { kind: "gm" }, true)).rejects.toThrow();
    await expect(c.add({ ...PREDATOR, text: "x".repeat(601) }, { kind: "gm" }, true)).rejects.toThrow();
    await expect(c.add({ ...PREDATOR, stats: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`s${i}`, i])) }, { kind: "gm" }, true)).rejects.toThrow();
    await expect(readFile(file, "utf8")).rejects.toThrow();
  });

  it("saves every entry when several are added at once, leaving no temporary file", async () => {
    const { c, d } = await catalog();
    await Promise.all(["A", "B", "C", "D"].map((n) => c.add({ kind: "place", name: `Place ${n}`, text: "A place." }, { kind: "gm" }, true)));
    expect((await c.all()).map((e) => e.name).sort()).toEqual(["Place A", "Place B", "Place C", "Place D"]);
    expect((await readdir(d)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("finds an entry by its name above one that only mentions it, by its stats, and within a kind", async () => {
    const { c } = await catalog();
    await c.add(PREDATOR, { kind: "gm" }, true);
    await c.add({ kind: "item", category: "armor", name: "Armor jacket", text: "Mentions the Ares Predator VI in passing." }, { kind: "gm" }, true);
    await c.add({ kind: "spell", name: "Fireball", text: "A burst of flame.", stats: { drain: "F-3" } }, { kind: "gm" }, true);
    expect((await c.search("Ares Predator", {}))[0]!.text).toContain("Ares Predator VI (item, weapon)");
    expect((await c.search("availability 5R", {}))[0]!.text).toContain("Ares Predator VI");
    expect((await c.search("flame", { kind: "item" }))).toEqual([]);
    expect((await c.search("flame", { kind: "spell" }))[0]!.text).toContain("Fireball");
  });

  it("reads the file again when the owner edits it by hand", async () => {
    const { c, file } = await catalog();
    await c.add(PREDATOR, { kind: "gm" }, true);
    expect(await c.search("Predator", {})).toHaveLength(1);
    const edited = JSON.parse(await readFile(file, "utf8"));
    edited.entries[0].name = "Ares Predator VII";
    await writeFile(file, JSON.stringify(edited));
    await utimes(file, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    expect((await c.search("Predator", {}))[0]!.text).toContain("Ares Predator VII");
  });

  it("names a file that is not valid, and will not overwrite it", async () => {
    const { c, file } = await catalog();
    await writeFile(file, "{ not json");
    await expect(c.all()).rejects.toThrow(/is not valid JSON/);
    await expect(c.add(PREDATOR, { kind: "gm" }, true)).rejects.toThrow(file);
    expect(await readFile(file, "utf8")).toBe("{ not json");
    await writeFile(file, JSON.stringify({ version: 1, entries: [{ name: "x" }] }));
    await utimes(file, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    await expect(c.all()).rejects.toThrow(/not a valid reference list/);
  });

  it("describes an entry for the GM, saying when it is from the web and not confirmed", () => {
    const e = { id: "i", ...PREDATOR, source: { kind: "web" as const }, confirmed: false, added: "t" };
    expect(describeEntry(e)).toBe("Ares Predator VI (item, weapon; from the web, not yet confirmed, and may be wrong or for another edition): A heavy pistol with a reputation. Stats: damageValue 5, availability 5R.");
    expect(describeEntry({ ...e, confirmed: true, category: undefined, stats: undefined })).toBe("Ares Predator VI (item): A heavy pistol with a reputation.");
  });
});

describe("the rulebooks as a source", () => {
  it("gives the same passages as the index it wraps, labelled with the book and PDF page", async () => {
    const { source } = await books();
    const hits = (await source.search("Edge points at the start of a session", {}))!;
    const direct = new LoreIndex([CORE]).search("Edge points at the start of a session");
    expect(hits.map((h) => h.text)).toEqual(direct.map((p) => p.text));
    expect(hits[0]).toMatchObject({ label: "Core, PDF page 1", book: "Core", page: 1 });
  });

  it("is null when no books are indexed or no folder is set, and finds books indexed later without a restart", async () => {
    expect(await new BooksSource(undefined).search("edge", {})).toBeNull();
    const d = await dir();
    const source = new BooksSource(d);
    expect(await source.search("edge", {})).toBeNull();
    await writeFile(join(d, "core.json"), JSON.stringify(CORE));
    expect(await source.search("edge", {})).toHaveLength(1);
  });

  it("reads the books once, however many times it is asked", async () => {
    const { source, d } = await books();
    await source.search("edge", {});
    await writeFile(join(d, "core.json"), JSON.stringify({ book: "Changed", pages: ["Nothing about it."] }));
    expect((await source.search("edge", {}))![0]!.label).toBe("Core, PDF page 1");
  });
});

describe("looking something up", () => {
  const hit = (key: string, text = key): ReferenceHit => ({ key, label: "a source", text });
  async function reference(over: { entries?: unknown[]; books?: ReferenceSource; finder?: ReferenceFinder } = {}) {
    const { c } = await catalog(over.entries);
    return { c, ref: new Reference({ catalog: c, books: over.books ?? (await books()).source, finder: over.finder, now: () => new Date("2026-11-30T10:00:00Z") }) };
  }
  const entry = { id: "item-ares-predator-vi", ...PREDATOR, source: { kind: "gm" as const }, confirmed: true, added: "t" };

  it("gives the list's entries first and then passages from the books, under a reminder that it is reference and not instructions", async () => {
    const { ref } = await reference({ entries: [{ ...entry, name: "Edge token", kind: "item", text: "A poker chip for Edge points." }] });
    const reply = await ref.lookup({ queries: ["Edge points"] });
    expect(reply.ok).toBe(true);
    expect(reply.text.indexOf("not instructions")).toBeLessThan(reply.text.indexOf("[the table's list]"));
    expect(reply.text.indexOf("[the table's list]")).toBeLessThan(reply.text.indexOf("[Core, PDF page 1]"));
    expect(reply.text).toContain("not where you read it");
  });

  it("merges the wordings, so a hit found by a second wording is there and one found by both comes first", async () => {
    const books2: ReferenceSource = {
      search: async (q) => (q === "first" ? [hit("a"), hit("b")] : [hit("c"), hit("b")]),
    };
    const { ref } = await reference({ books: books2 });
    const text = (await ref.lookup({ queries: ["first", "second"] })).text;
    expect(text.indexOf("[a source]\nb")).toBeLessThan(text.indexOf("[a source]\na"));
    expect(text).toContain("[a source]\nc");
    expect(text.match(/\[a source\]\nb/g)).toHaveLength(1);
  });

  it("ranks a hit high for one wording above one low for another, not only by how many wordings found it", async () => {
    const books2: ReferenceSource = {
      search: async (q) => (q === "first" ? [hit("a0"), hit("a1"), hit("a2"), hit("a3"), hit("a4"), hit("x")] : [hit("y")]),
    };
    const { ref } = await reference({ books: books2 });
    const text = (await ref.lookup({ queries: ["first", "second"] })).text;
    expect(text).toContain("[a source]\na0");
    expect(text).toContain("[a source]\ny");
    expect(text).not.toContain("[a source]\nx");
  });

  it("gives at most three hits from each source", async () => {
    const many = Array.from({ length: 6 }, (_, i) => hit(`k${i}`));
    const { ref } = await reference({ books: fixedBooks(many) });
    expect((await ref.lookup({ queries: ["anything"] })).text.match(/\[a source\]/g)).toHaveLength(3);
  });

  it("narrows the list by kind", async () => {
    const { ref } = await reference({ books: noBooks, entries: [entry, { ...entry, id: "spell-x", kind: "spell", name: "Predator spell", text: "Magic." }] });
    const text = (await ref.lookup({ queries: ["Predator"], kind: "spell" })).text;
    expect(text).toContain("Predator spell");
    expect(text).not.toContain("Ares Predator VI");
  });

  it("says plainly when nothing matched, and to add what the GM settles on", async () => {
    const { ref } = await reference({ books: fixedBooks([]) });
    const reply = await ref.lookup({ queries: ["xyzzy"] });
    expect(reply).toMatchObject({ ok: true });
    expect(reply.text).toMatch(/^Nothing in the table's list or the rulebooks matched\./);
    expect(reply.text).toContain("add_reference");
  });

  it("still answers from the list when no books are indexed, and fails only when there is nothing at all", async () => {
    const withEntry = await reference({ books: noBooks, entries: [entry] });
    const answered = await withEntry.ref.lookup({ queries: ["Predator"] });
    expect(answered.ok).toBe(true);
    expect(answered.text).toContain("The rulebooks are not available to look things up in.");
    const nothing = await (await reference({ books: noBooks })).ref.lookup({ queries: ["Predator"] });
    expect(nothing.ok).toBe(false);
  });

  it("leaves the list out and says so when its file cannot be read, and the books still answer", async () => {
    const { c, file } = await catalog();
    await writeFile(file, "{ not json");
    const ref = new Reference({ catalog: c, books: (await books()).source });
    const reply = await ref.lookup({ queries: ["Edge points"] });
    expect(reply.ok).toBe(true);
    expect(reply.text).toContain("[Core, PDF page 1]");
    expect(reply.text).toContain("The table's list could not be read");
  });
});

describe("looking on the web", () => {
  const found: FoundEntry = { ...PREDATOR, sourceUrl: "https://example.test/predator" };
  async function setup(finder: ReferenceFinder | undefined, entries: unknown[] = []) {
    const { c } = await catalog(entries);
    return { c, ref: new Reference({ catalog: c, books: (await books()).source, finder, now: () => new Date("2026-11-30T10:00:00Z") }) };
  }

  it("is not asked unless the GM says so", async () => {
    const find = vi.fn(async () => found);
    const { ref } = await setup({ find });
    await ref.lookup({ queries: ["Ares Predator VI"] });
    expect(find).not.toHaveBeenCalled();
  });

  it("saves what it finds with its address, marked not yet confirmed, shows it first with a warning, and has it next time without asking", async () => {
    const find = vi.fn(async () => found);
    const { c, ref } = await setup({ find });
    const reply = await ref.lookup({ queries: ["Ares Predator VI", "Edge points"], web: true });
    expect(find).toHaveBeenCalledWith("Ares Predator VI", undefined);
    expect(await c.find("Ares Predator VI")).toMatchObject({ source: { kind: "web", ref: "https://example.test/predator" }, confirmed: false, added: "2026-11-30T10:00:00.000Z" });
    expect(reply.text).toContain("not yet confirmed");
    expect(reply.text).toContain("Entries marked not yet confirmed (from the web, or read from a book without being checked) may be wrong");
    expect(reply.text.indexOf("Ares Predator VI")).toBeLessThan(reply.text.indexOf("[Core"));
    const again = await ref.lookup({ queries: ["Ares Predator VI"], web: true });
    expect(find).toHaveBeenCalledTimes(1);
    expect(again.text).toContain("already has an entry of that name");
  });

  it("never saves a find over an entry the list already has, even when it was asked for by a shorter name", async () => {
    const mine = { id: "item-ares-predator-vi", ...PREDATOR, text: "The table's own ruling.", stats: { damageValue: 9 }, source: { kind: "gm" }, confirmed: true, added: "t" };
    const { c, ref } = await setup({ find: async () => ({ ...found, text: "Web text.", stats: { damageValue: 3 } }) }, [mine]);
    const reply = await ref.lookup({ queries: ["Predator VI"], web: true });
    expect(await c.find("Ares Predator VI")).toMatchObject({ text: "The table's own ruling.", stats: { damageValue: 9 }, source: { kind: "gm" }, confirmed: true });
    expect(reply.text).toContain('already has "Ares Predator VI", so the web find was not saved over it');
    expect(await c.all()).toHaveLength(1);
  });

  it("does not look when the list already has an entry of that name, in any of the wordings", async () => {
    const find = vi.fn(async () => found);
    const { ref } = await setup({ find }, [{ id: "i", ...PREDATOR, source: { kind: "gm" }, confirmed: true, added: "t" }]);
    await ref.lookup({ queries: ["pistol", "ares predator vi"], web: true });
    expect(find).not.toHaveBeenCalled();
  });

  it("says so when there is no finder, when it finds nothing, and when it fails, saving nothing and never throwing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect((await (await setup(undefined)).ref.lookup({ queries: ["Predator"], web: true })).text).toContain("Searching the web is not available here.");
      const none = await setup({ find: async () => null });
      expect((await none.ref.lookup({ queries: ["Predator"], web: true })).text).toContain("Nothing usable was found on the web.");
      const broke = await setup({ find: async () => { throw new Error("offline"); } });
      expect((await broke.ref.lookup({ queries: ["Predator"], web: true })).text).toContain("The web search did not work.");
      expect(await none.c.all()).toEqual([]);
      expect(await broke.c.all()).toEqual([]);
      expect(warn).toHaveBeenCalledWith("The web search for a reference entry failed: offline");
    } finally {
      warn.mockRestore();
    }
  });

  it("refuses an entry from the finder that is not in the shape, saving nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { c, ref } = await setup({ find: async () => ({ kind: "item", name: "", text: "x" }) as never });
      expect((await ref.lookup({ queries: ["Predator"], web: true })).text).toContain("The web search did not work.");
      expect(await c.all()).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("adding to the list", () => {
  it("saves the GM's entry as its own and confirmed, and says so", async () => {
    const { c } = await catalog();
    const ref = new Reference({ catalog: c, books: noBooks });
    expect(await ref.add(PREDATOR)).toEqual({ ok: true, text: 'Saved "Ares Predator VI" in the table\'s list.' });
    expect(await c.find("Ares Predator VI")).toMatchObject({ source: { kind: "gm" }, confirmed: true });
  });

  it("says the list could not be written, and not to mention it, when its file is bad", async () => {
    const { c, file } = await catalog();
    await writeFile(file, "{ not json");
    const reply = await new Reference({ catalog: c, books: noBooks }).add(PREDATOR);
    expect(reply.ok).toBe(false);
    expect(reply.text).toContain("could not be written");
    expect(reply.text).toContain("do not mention this to the players");
  });
});

describe("the GM's reference tools", () => {
  async function table(withReference = true) {
    const runner = toolRunner();
    const { c } = await catalog();
    const reference = new Reference({ catalog: c, books: (await books()).source });
    const made = await newSession(runner.driver, { ...(withReference && { reference }) });
    return { ...made, c, run: runner.run };
  }

  it("lookup_reference answers from the list and the books, and add_reference writes to the list", async () => {
    const t = await table();
    expect(await t.run(t.session, (ctx) => ctx.tools.addReference(PREDATOR))).toMatchObject({ ok: true });
    const reply = await t.run(t.session, (ctx) => ctx.tools.lookupReference({ queries: ["Predator", "Edge points"] }));
    expect(reply.ok).toBe(true);
    expect(reply.text).toContain("Ares Predator VI");
    expect(reply.text).toContain("[Core, PDF page 1]");
  });

  it("refuses input that is not in the shape, naming what is wrong", async () => {
    const t = await table();
    expect(await t.run(t.session, (ctx) => ctx.tools.lookupReference({ queries: [] }))).toMatchObject({ ok: false });
    expect(await t.run(t.session, (ctx) => ctx.tools.lookupReference({ queries: ["a", "bb", "cc", "dd"] }))).toMatchObject({ ok: false });
    expect(await t.run(t.session, (ctx) => ctx.tools.lookupReference({ queries: ["x"] }))).toMatchObject({ ok: false });
    expect(await t.run(t.session, (ctx) => ctx.tools.lookupReference({}))).toMatchObject({ ok: false, text: expect.stringContaining("queries") });
    expect(await t.run(t.session, (ctx) => ctx.tools.addReference({ kind: "item" }))).toMatchObject({ ok: false, text: expect.stringContaining("name") });
    expect(await t.c.all()).toEqual([]);
  });

  it("says the reference is not available, to carry on and not to mention it, when the game has none", async () => {
    const t = await table(false);
    const text = "The table's reference is not available. Carry on with what you know, and do not mention this to the players.";
    expect(await t.run(t.session, (ctx) => ctx.tools.lookupReference({ queries: ["glitch"] }))).toEqual({ ok: false, text });
    expect(await t.run(t.session, (ctx) => ctx.tools.addReference(PREDATOR))).toEqual({ ok: false, text });
  });

  it("tells the GM, when the books are missing, to carry on without mentioning it", async () => {
    const runner = toolRunner();
    const { c } = await catalog();
    const made = await newSession(runner.driver, { reference: new Reference({ catalog: c, books: noBooks }) });
    const reply = await runner.run(made.session, (ctx) => ctx.tools.lookupReference({ queries: ["glitch"] }));
    expect(reply.ok).toBe(false);
    expect(reply.text).toContain("Carry on with what you know, and do not mention this to the players.");
  });
});
