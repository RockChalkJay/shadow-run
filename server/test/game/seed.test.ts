import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { arrayIn, Catalog, describeEntry, editionOf, whyTextNotOnPage, findPagesOfType, PAGE_TYPES, promptFor, claudePageReader, findTablePages, pagesLeft, readPage, seedPages, whyNotOnPage, type PageReader } from "../../src/reference/index.js";

const FAKE = fileURLToPath(new URL("../fake-claude-gm.mjs", import.meta.url));
afterEach(() => vi.unstubAllEnvs());

const PAGE = "heavy pistols WEAPON Ares Predator VI DV 3P MODES SA/BF ATTACK RATINGS 10/10/8/—/— AMMO 15(c) 2(L) 750¥ Browning Ultra Power 3P SA 10/9/6/—/— 10(c) 2(L) 315¥ Ruger Super Warhawk 4P SA 8/11/8/—/— 6(cy) 3(L) 400¥";
const predator = { kind: "item", category: "weapon", name: "Ares Predator VI", text: "A heavy pistol.", stats: { damageValue: "3P", modes: "SA/BF", attackRatings: "10/10/8/-/-", ammo: "15(c)", availability: "2(L)", cost: "750¥" } };
const browning = { kind: "item", category: "weapon", name: "Browning Ultra Power", text: "A heavy pistol.", stats: { damageValue: "3P", cost: "315¥" } };
const page = (text = PAGE) => ({ book: "Core", number: 256, text });
const reader = (...replies: string[]): PageReader & { calls: number } => {
  const r = Object.assign(async () => replies[Math.min(r.calls++, replies.length - 1)]!, { calls: 0 });
  return r;
};

describe("finding the pages with tables", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => `Item ${i} 3(L) ${i + 1},000¥`).join(" ");
  it("takes the pages with many prices, counting from 1, and leaves the rest", () => {
    expect(findTablePages(["prose only", rows(8), rows(7), `${rows(20)} more`, ""])).toEqual([2, 4]);
    expect(findTablePages([rows(3)], 3)).toEqual([1]);
    expect(findTablePages([])).toEqual([]);
  });
  it("does not take spell lines or vehicle blocks, whose numbers cannot be tied to their names", () => {
    expect(findTablePages(["RANGE LOS TYPE P DURATION I LOS LOS LOS LOS", "HANDLING ACCELERATION SPEED INTERVAL"])).toEqual([]);
  });
});

describe("the pages left to read", () => {
  it("leaves out the pages an earlier run read, and gives every chosen page again when asked to redo", () => {
    expect(pagesLeft([254, 256, 262], [256], false)).toEqual([254, 262]);
    expect(pagesLeft([254, 256, 262], [256, 999], true)).toEqual([254, 256, 262]);
    expect(pagesLeft([254], [], false)).toEqual([254]);
    expect(pagesLeft([], [1], false)).toEqual([]);
  });
});

describe("whether a page backs an entry", () => {
  const entry = (over: object = {}) => ({ ...predator, ...over }) as never;
  it("accepts an entry whose name is on the page with its numbers after it, whatever the capitals, quotes and dashes", () => {
    expect(whyNotOnPage(entry(), PAGE)).toBeNull();
    expect(whyNotOnPage(entry({ name: "ARES PREDATOR VI" }), PAGE)).toBeNull();
    expect(whyNotOnPage(entry(), PAGE.replace("—/—", "–/–"))).toBeNull();
  });
  it("refuses a name that is not on the page, and a number that is not there or is far from the name", () => {
    expect(whyNotOnPage(entry({ name: "Ares Executioner" }), PAGE)).toBe("its name is not on the page");
    expect(whyNotOnPage(entry({ stats: { cost: "999¥" } }), PAGE)).toBe("a number it gives is not next to its name on the page");
    const far = `Ares Predator VI ${"filler words ".repeat(40)} 750¥`;
    expect(whyNotOnPage(entry({ stats: { cost: "750¥" } }), far)).toBe("a number it gives is not next to its name on the page");
  });
  it("reads a curly quote on the page as the straight one a reader writes", () => {
    expect(whyNotOnPage(entry({ name: "Ruger's \"Hammer\"", stats: { cost: "400¥" } }), "Ruger’s “Hammer” DV 4P 400¥")).toBeNull();
    expect(whyNotOnPage(entry({ name: "Ruger’s “Hammer”", stats: { cost: "400¥" } }), "Ruger's \"Hammer\" DV 4P 400¥")).toBeNull();
  });
  it("does not need a number for an entry with none, and ignores a dash standing for no value", () => {
    expect(whyNotOnPage(entry({ stats: undefined }), PAGE)).toBeNull();
    expect(whyNotOnPage(entry({ stats: { far: "—", cost: "750¥" } }), "Ares Predator VI DV 3P 750¥")).toBeNull();
    expect(whyNotOnPage(entry({ stats: { far: "-", cost: "750¥" } }), "Ares Predator VI DV 3P 750¥")).toBeNull();
  });
  it("accepts the numbers at any place the name is, not only the first", () => {
    const text = `Ares Predator VI in the index. ${"words ".repeat(80)} Ares Predator VI DV 3P 750¥`;
    expect(whyNotOnPage(entry({ stats: { damageValue: "3P", cost: "750¥" } }), text)).toBeNull();
  });
  it("takes a number from the name, not from the next row", () => {
    expect(whyNotOnPage(entry({ name: "Ruger Super Warhawk", stats: { cost: "750¥" } }), PAGE)).toBe("a number it gives is not next to its name on the page");
  });
});

describe("reading a reply as a list", () => {
  it("finds the list plain, in a code fence, or among words, and nothing when there is none", () => {
    expect(arrayIn('[{"a":1}]')).toEqual([{ a: 1 }]);
    expect(arrayIn('```json\n[{"a":1}]\n```')).toEqual([{ a: 1 }]);
    expect(arrayIn('Here: [{"a":1}] done.')).toEqual([{ a: 1 }]);
    expect(arrayIn("[]")).toEqual([]);
    expect(arrayIn("no list here")).toBeNull();
    expect(arrayIn("[ broken")).toBeNull();
  });
});

describe("reading a page", () => {
  it("keeps the entries the page backs, and says what it left out and why", async () => {
    const hallucinated = { ...predator, name: "Ares Executioner" };
    const wrongShape = { kind: "gadget", name: "Thing", text: "x" };
    const result = await readPage(reader(JSON.stringify([predator, browning, hallucinated, wrongShape])), page());
    expect(result.entries.map((e) => e.name)).toEqual(["Ares Predator VI", "Browning Ultra Power"]);
    expect(result.dropped).toEqual([
      { name: "Ares Executioner", why: "its name is not on the page" },
      { name: "Thing", why: "it is not in the shape of an entry" },
    ]);
    expect(result.unreadable).toBe(false);
  });
  it("asks once more when the reply is not a list, and gives up after that, without counting an empty list as a failure", async () => {
    const twice = reader("not json", JSON.stringify([predator]));
    expect((await readPage(twice, page())).entries).toHaveLength(1);
    expect(twice.calls).toBe(2);
    const never = reader("nope");
    expect(await readPage(never, page())).toEqual({ entries: [], dropped: [], unreadable: true });
    expect(never.calls).toBe(2);
    const empty = reader("[]");
    expect(await readPage(empty, page())).toEqual({ entries: [], dropped: [], unreadable: false });
    expect(empty.calls).toBe(1);
  });
});

describe("filling the list from pages", () => {
  async function setup() {
    const dir = await mkdtemp(join(tmpdir(), "sr-seed-"));
    return { catalog: new Catalog(join(dir, "entries.json")), dir };
  }
  const now = () => new Date("2026-12-02T10:00:00Z");

  it("saves each entry with its book and page, as confirmed, and counts what it did", async () => {
    const { catalog } = await setup();
    const seen: Array<[number, number]> = [];
    const totals = await seedPages({ catalog, read: reader(JSON.stringify([predator, browning, { ...predator, name: "Ares Executioner" }])), book: "Core", pages: new Map([[256, PAGE]]), now, onPage: (n, _r, added) => void seen.push([n, added]) });
    expect(totals).toEqual({ pages: 1, added: 2, refreshed: 0, skipped: 0, dropped: 1, unreadable: [], otherEdition: [] });
    expect(seen).toEqual([[256, 2]]);
    expect(await catalog.find("Ares Predator VI")).toMatchObject({ source: { kind: "book", ref: "Core, PDF page 256" }, confirmed: true, added: "2026-12-02T10:00:00.000Z", stats: { cost: "750¥" } });
  });

  it("never replaces what the GM or the web put in the list, and counts it as already there", async () => {
    const { catalog } = await setup();
    await catalog.add({ ...predator, text: "The table's ruling." } as never, { kind: "gm" }, true);
    await catalog.add({ ...browning, text: "From the web." } as never, { kind: "web", ref: "https://x.test" }, false);
    const totals = await seedPages({ catalog, read: reader(JSON.stringify([predator, browning])), book: "Core", pages: new Map([[256, PAGE]]), refresh: true });
    expect(totals).toMatchObject({ added: 0, refreshed: 0, skipped: 2 });
    expect(await catalog.find("Ares Predator VI")).toMatchObject({ text: "The table's ruling.", source: { kind: "gm" } });
    expect(await catalog.find("Browning Ultra Power")).toMatchObject({ text: "From the web.", source: { kind: "web" } });
  });

  it("leaves an entry from the book alone on a second run, and replaces it only when asked to refresh", async () => {
    const { catalog } = await setup();
    await seedPages({ catalog, read: reader(JSON.stringify([predator])), book: "Core", pages: new Map([[256, PAGE]]) });
    const again = await seedPages({ catalog, read: reader(JSON.stringify([{ ...predator, text: "Corrected." }])), book: "Core", pages: new Map([[256, PAGE]]) });
    expect(again).toMatchObject({ added: 0, refreshed: 0, skipped: 1 });
    expect((await catalog.find("Ares Predator VI"))!.text).toBe("A heavy pistol.");
    const refreshed = await seedPages({ catalog, read: reader(JSON.stringify([{ ...predator, text: "Corrected." }])), book: "Core", pages: new Map([[256, PAGE]]), refresh: true });
    expect(refreshed).toMatchObject({ added: 0, refreshed: 1, skipped: 0 });
    expect((await catalog.all())).toHaveLength(1);
    expect((await catalog.find("Ares Predator VI"))!.text).toBe("Corrected.");
  });

  it("lists the pages whose reply could not be read, and carries on with the rest", async () => {
    const { catalog } = await setup();
    const read: PageReader = async (p) => (p.number === 1 ? "nope" : JSON.stringify([predator]));
    const totals = await seedPages({ catalog, read, book: "Core", pages: new Map([[1, PAGE], [2, PAGE]]) });
    expect(totals).toMatchObject({ pages: 2, added: 1, unreadable: [1] });
  });
});

describe("the page reader", () => {
  it("runs the CLI with no tools, handing it the book, the page and the text, and returns what it said", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sr-seed-cli-"));
    const script = join(dir, "script.json");
    const log = join(dir, "log.jsonl");
    await writeFile(script, JSON.stringify([{ steps: [{ say: JSON.stringify([predator]) }] }]));
    vi.stubEnv("FAKE_GM_SCRIPT", script);
    vi.stubEnv("FAKE_GM_LOG", log);
    const out = await claudePageReader({ claudeBin: FAKE, workDir: join(dir, "work") })({ book: "Core", number: 256, text: PAGE });
    expect(JSON.parse(out)).toEqual([predator]);
    const [run] = (await readFile(log, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
    expect(run!.argv[run!.argv.indexOf("--tools") + 1]).toBe("");
    expect(run!.argv).not.toContain("--allowedTools");
    expect(run!.argv).not.toContain("--mcp-config");
    expect(run!.stdin).toBe(`Core, PDF page 256:\n\n${PAGE}`);
    expect(run!.model).toBe("sonnet");
    expect(run!.systemPrompt).toContain("copy every number exactly as written");
    expect(run!.systemPrompt).toContain("add nothing the page does not say");
  });
  it("fails when the process does", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sr-seed-cli-"));
    await expect(claudePageReader({ claudeBin: join(dir, "none"), workDir: join(dir, "w") })({ book: "Core", number: 1, text: "x" })).rejects.toThrow(/Could not start claude/);
  });
});

describe("the prompts for each sort of page", () => {
  it("names the edition, and keeps vehicles and drones to the vehicle prompt", () => {
    expect(promptFor("gear", "5th Edition")).toContain("Shadowrun 5th Edition");
    expect(promptFor("gear")).toContain("Vehicles and drones are not yours");
    expect(promptFor("vehicle")).toContain('"kind": "vehicle"');
    expect(promptFor("vehicle")).toContain("Pilot or Handling");
    for (const t of PAGE_TYPES) expect(promptFor(t)).toContain("Reply []");
  });
  it("checks a vehicle's numbers anywhere on the page, but a table row's beside its name", () => {
    const text = "Handling 4/5 Speed 3\nRoadmaster Body 12 Pilot 1";
    const entry = { kind: "vehicle" as const, name: "Roadmaster", text: "A truck.", stats: { handling: "4/5" } };
    expect(whyNotOnPage(entry, text)).toMatch(/not next to its name/);
    expect(whyNotOnPage(entry, text, "anywhere")).toBeNull();
  });
});

describe("finding the pages of each sort", () => {
  const prices = Array.from({ length: 3 }, (_, i) => `${i + 1},000¥`).join(" ");
  const npcBlock = "Mafia Soldato\nB\n3\nSkills: Firearms 4\nGear: Armor clothing\n";
  it("finds vehicle tables by their capital headings and prices, and NPC pages by two blocks with a Skills and a Gear line", () => {
    const pages = [`HAND SPEED PILOT SENSOR SEAT ${prices}`, `Pilot and Handling and Sensor are explained in prose. ${prices}`, `${npcBlock}${npcBlock}`, npcBlock, "Seattle is a city."];
    expect(findPagesOfType("vehicle", pages)).toEqual([1]);
    expect(findPagesOfType("npc", pages)).toEqual([3]);
  });
  it("finds no places or runs on its own, and gear as before", () => {
    expect(findPagesOfType("setting", ["Seattle is a city."])).toEqual([]);
    expect(findPagesOfType("story", ["Run: Hit the Lab."])).toEqual([]);
    expect(findPagesOfType("gear", [Array(8).fill("100¥").join(" ")])).toEqual([1]);
  });
});

describe("whether a page backs the words of an entry", () => {
  const page = "Renraku Computer Systems is a megacorporation from Japan, with its seat in Seattle. Its arcology went offline in 2059, the start of Crash 2.0.";
  it("takes text whose meaning words are on the page, in other forms, and refuses text about things the page never mentions", () => {
    expect(whyTextNotOnPage("A megacorporation from Japan with its seat in Seattle.", page)).toBeNull();
    expect(whyTextNotOnPage("The arcologies went offline", page)).toBeNull();
    expect(whyTextNotOnPage("A syndicate of smugglers who run the docks and bribe the harbor police", page)).toBe("its text says things the page does not");
  });
  it("asks for seven in ten of the words by default, counting each word once", () => {
    const letters = "alpha bravo charlie delta echo foxtrot golf";
    expect(whyTextNotOnPage(`${letters} hotel india juliet`, letters)).toBeNull();
    expect(whyTextNotOnPage(`${letters} hotel india juliet kilo`, letters)).toBe("its text says things the page does not");
    expect(whyTextNotOnPage("Seattle megacorporation smugglers docks", page)).toBe("its text says things the page does not");
    expect(whyTextNotOnPage("Seattle Seattle Seattle Seattle megacorporation smugglers", page)).toBe("its text says things the page does not");
  });

  it("wants every word of a text of fewer than three meaning words on the page, and uses the share it is given", () => {
    expect(whyTextNotOnPage("A faction.", page)).toBe("its text says things the page does not");
    expect(whyTextNotOnPage("Seattle megacorporation.", page)).toBeNull();
    expect(whyTextNotOnPage("Fixer in Seattle.", page)).toBe("its text says things the page does not");
    expect(whyTextNotOnPage("A of the.", page)).toBeNull();
    expect(whyTextNotOnPage("Seattle megacorporation smugglers docks", page, 0.4)).toBeNull();
    expect(whyTextNotOnPage("Seattle megacorporation smugglers docks", page, 0.9)).toBe("its text says things the page does not");
  });
});

describe("what each sort of page is trusted with", () => {
  const SETTING = "Renraku Computer Systems is a megacorporation from Japan, with its seat in Seattle. Aztechnology is a megacorporation from Aztlan.";
  const renraku = { kind: "faction", category: "corporation", name: "Renraku Computer Systems", text: "A megacorporation from Japan with its seat in Seattle." };
  const invented = { kind: "faction", category: "gang", name: "Aztechnology", text: "A street gang of smugglers who bribe the harbor police and control the docks." };

  it("drops a place, faction, person or run whose text says things the page does not, but not a gear entry's plain description", async () => {
    for (const type of ["setting", "story", "npc"] as const) {
      const result = await readPage(reader(JSON.stringify([renraku, invented])), { book: "Core", number: 1, text: SETTING, type });
      expect(result.entries.map((e) => e.name)).toEqual(["Renraku Computer Systems"]);
      expect(result.dropped).toEqual([{ name: "Aztechnology", why: "its text says things the page does not" }]);
    }
    const gear = await readPage(reader(JSON.stringify([{ ...predator, text: "A very different thing than the page says about anything at all, ever." }])), page());
    expect(gear.entries).toHaveLength(1);
    const vehicle = await readPage(reader(JSON.stringify([{ kind: "vehicle", name: "Ares Predator VI", text: "A zeppelin carrying ostriches across oceans." }])), page(), );
    expect(vehicle.entries).toHaveLength(1);
  });

  it("saves gear as confirmed and the other sorts as not yet confirmed", async () => {
    for (const [type, confirmed] of [["gear", true], ["vehicle", false], ["npc", false], ["setting", false], ["story", false]] as const) {
      const dir = await mkdtemp(join(tmpdir(), "sr-seed-"));
      const catalog = new Catalog(join(dir, "entries.json"));
      const entry = type === "vehicle" ? { kind: "vehicle", name: "Ares Predator VI", text: "A vehicle.", stats: { cost: "750¥" } } : { ...predator, kind: type === "gear" ? "item" : "other" };
      await seedPages({ catalog, read: reader(JSON.stringify([entry])), book: "Core", type, pages: new Map([[256, PAGE]]) });
      expect((await catalog.find("Ares Predator VI"))?.confirmed).toBe(confirmed);
    }
  });

  it("does not refresh an entry the owner has confirmed, of a sort that is saved as not yet confirmed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sr-seed-"));
    const catalog = new Catalog(join(dir, "entries.json"));
    const place = { kind: "place", name: "Seattle", text: "A city in the Pacific Northwest." };
    const text = "Seattle is a city in the Pacific Northwest.";
    const seed = (refresh: boolean, body: string) => seedPages({ catalog, read: reader(JSON.stringify([{ ...place, text: body }])), book: "Core", type: "setting", refresh, pages: new Map([[1, text]]) });
    await seed(false, place.text);
    expect((await catalog.find("Seattle"))!.confirmed).toBe(false);
    await catalog.add({ ...place, text: "Checked by the owner." } as never, { kind: "book", ref: "Core, PDF page 1" }, true);
    expect(await seed(true, place.text)).toMatchObject({ refreshed: 0, skipped: 1 });
    expect(await catalog.find("Seattle")).toMatchObject({ text: "Checked by the owner.", confirmed: true });
    await catalog.add({ ...place, text: "Not yet read." } as never, { kind: "book", ref: "Core, PDF page 1" }, false);
    expect(await seed(true, place.text)).toMatchObject({ refreshed: 1 });
    expect((await catalog.find("Seattle"))!.text).toBe(place.text);
  });

  it("tells the GM, in its own words, that an entry read from a book and not confirmed is not from the web", () => {
    const e = { id: "i", ...predator, source: { kind: "book" as const, ref: "Core, PDF page 256" }, confirmed: false, added: "t" } as never;
    expect(describeEntry(e)).toContain("read from a book by the game and not yet confirmed: check it against the book if it matters");
    expect(describeEntry(e)).not.toContain("from the web");
    expect(describeEntry({ ...(e as object), source: { kind: "web" }, confirmed: false } as never)).toContain("from the web, not yet confirmed, and may be wrong or for another edition");
    const gm = describeEntry({ ...(e as object), source: { kind: "gm" }, confirmed: false } as never);
    expect(gm).toContain("; not yet confirmed)");
    expect(gm).not.toContain("book");
  });
});

describe("editions", () => {
  async function setup() {
    const dir = await mkdtemp(join(tmpdir(), "sr-seed-"));
    return new Catalog(join(dir, "entries.json"));
  }
  const read = () => reader(JSON.stringify([predator]));

  it("records the edition in the reference when one is named, and none for the default", async () => {
    const plain = await setup();
    await seedPages({ catalog: plain, read: read(), book: "Core", pages: new Map([[256, PAGE]]) });
    expect((await plain.find("Ares Predator VI"))!.source.ref).toBe("Core, PDF page 256");
    const named = await setup();
    await seedPages({ catalog: named, read: read(), book: "Core", edition: "5th Edition", pages: new Map([[256, PAGE]]) });
    expect((await named.find("Ares Predator VI"))!.source.ref).toBe("Core, edition 5th Edition, PDF page 256");
  });

  it("reads the edition back from a reference, taking the default when there is none", () => {
    expect(editionOf("Core, edition 5th Edition, PDF page 256")).toBe("5th Edition");
    // A book whose own name ends in brackets or parentheses is not taken for an edition.
    expect(editionOf("Shadowrun [Core], PDF page 5")).toBe("6th Edition");
    expect(editionOf("Companion (Core Character Rulebook), PDF page 5")).toBe("6th Edition");
    expect(editionOf("Core, edition Anniversary, 20th, PDF page 256")).toBe("Anniversary, 20th");
    expect(editionOf("Core, PDF page 256")).toBe("6th Edition");
    expect(editionOf(undefined)).toBe("6th Edition");
  });

  it("keeps an entry from a book of another edition as it is, and reports it when a refresh would have replaced it", async () => {
    const catalog = await setup();
    await seedPages({ catalog, read: read(), book: "Core", pages: new Map([[256, PAGE]]) });
    const fifth = (refresh: boolean) => seedPages({ catalog, read: reader(JSON.stringify([{ ...predator, text: "Fifth." }])), book: "Core5", edition: "5th Edition", refresh, pages: new Map([[256, PAGE]]) });
    expect(await fifth(false)).toMatchObject({ added: 0, refreshed: 0, skipped: 1, otherEdition: [] });
    expect(await fifth(true)).toMatchObject({ added: 0, refreshed: 0, skipped: 1, otherEdition: ["Ares Predator VI (the list has it as 6th Edition, this is 5th Edition)"] });
    expect((await catalog.find("Ares Predator VI"))).toMatchObject({ text: "A heavy pistol.", source: { ref: "Core, PDF page 256" } });
  });

  it("takes editions that differ only in capitals or spacing as the same", async () => {
    const catalog = await setup();
    await seedPages({ catalog, read: read(), book: "Core", edition: "6th edition", pages: new Map([[256, PAGE]]) });
    const totals = await seedPages({ catalog, read: reader(JSON.stringify([{ ...predator, text: "Again." }])), book: "Core", refresh: true, pages: new Map([[256, PAGE]]) });
    expect(totals).toMatchObject({ refreshed: 1, otherEdition: [] });
  });

  it("refuses an edition too long for a reference before reading anything, so the list stays readable", async () => {
    const catalog = await setup();
    const r = read();
    await expect(seedPages({ catalog, read: r, book: "Core", edition: "x".repeat(300), pages: new Map([[256, PAGE]]) })).rejects.toThrow(/too long/);
    expect(r.calls).toBe(0);
  });

  it("still refreshes an entry from a book of the same edition, named or not, and reports nothing", async () => {
    const catalog = await setup();
    await seedPages({ catalog, read: read(), book: "Core", edition: "5th Edition", pages: new Map([[256, PAGE]]) });
    const totals = await seedPages({ catalog, read: reader(JSON.stringify([{ ...predator, text: "Corrected." }])), book: "Core", edition: "5th Edition", refresh: true, pages: new Map([[256, PAGE]]) });
    expect(totals).toMatchObject({ refreshed: 1, otherEdition: [] });
    expect((await catalog.find("Ares Predator VI"))!.text).toBe("Corrected.");
  });
});
