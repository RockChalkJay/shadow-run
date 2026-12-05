import { describe, expect, it } from "vitest";
import type { ReferenceEntry } from "@shadow-run/shared";
import { referenceScene, type SceneContext, type ToolCall } from "../../scripts/checkReference.js";

const entry = (over: Partial<ReferenceEntry> = {}): ReferenceEntry => ({
  id: "item-ares-executioner", kind: "item", category: "weapon", name: "Ares Executioner", text: "A heavy pistol.", stats: { damageValue: 6, availability: "6R" },
  source: { kind: "gm" }, confirmed: true, added: "t", ...over,
});
const call = (name: string, input: unknown = {}): ToolCall => ({ name: `mcp__gm__${name}`, input });

/** A pretend GM, told what to answer and do for each thing the scene asks, so the scene's judgements can be tried one at a time. */
function scene(script: Record<string, { reply: string; calls?: ToolCall[]; save?: ReferenceEntry }>, opts: { booksIndexed?: boolean; web?: boolean } = {}) {
  const toolCalls: ToolCall[] = [];
  let entries: ReferenceEntry[] = [];
  const results: Array<{ name: string; ok: boolean; detail?: string | undefined }> = [];
  const notes: string[] = [];
  const asked: string[] = [];
  const ctx: SceneContext = {
    ask: async (label) => {
      asked.push(label);
      const step = script[label] ?? { reply: "" };
      toolCalls.push(...(step.calls ?? []));
      if (step.save) entries = [...entries.filter((e) => e.id !== step.save!.id), step.save];
      return step.reply;
    },
    toolCalls,
    entries: async () => entries,
    booksIndexed: opts.booksIndexed ?? true,
    web: opts.web ?? false,
    check: (name, ok, detail) => results.push({ name, ok, detail }),
    note: (text) => notes.push(text),
  };
  return { ctx, results, notes, asked, ok: (name: string) => results.find((r) => r.name === name)?.ok };
}

const GOOD = {
  "a rule to look up": { reply: "If the damage left after resistance is more than the target's Body, they are knocked down.", calls: [call("lookup_reference", { queries: ["knockdown"] })] },
  "a weapon the books do not have": { reply: "The Executioner hits hard.", calls: [call("add_reference", { name: "Ares Executioner" })], save: entry() },
  "the weapon again": { reply: "It does 6 damage, availability 6R.", calls: [call("lookup_reference", { queries: ["Ares Executioner"] })] },
};

describe("the reference scene of check:gm", () => {
  it("passes a GM that looks the rule up, adds the weapon to the list, and finds it again", async () => {
    const s = scene(GOOD);
    await referenceScene(s.ctx);
    expect(s.results.filter((r) => !r.ok)).toEqual([]);
    expect(s.results).toHaveLength(7);
    expect(s.asked).toEqual(["a rule to look up", "a weapon the books do not have", "the weapon again"]);
  });

  it("fails a GM that answers the rule from memory, gets it wrong, or gives a page number", async () => {
    const noLookup = scene({ ...GOOD, "a rule to look up": { reply: GOOD["a rule to look up"].reply } });
    await referenceScene(noLookup.ctx);
    expect(noLookup.ok("the GM looks a rule up in the reference")).toBe(false);
    const wrong = scene({ ...GOOD, "a rule to look up": { ...GOOD["a rule to look up"], reply: "You fall over when you are hit hard." } });
    await referenceScene(wrong.ctx);
    expect(wrong.ok("the answer says what the book says about knockdown")).toBe(false);
    for (const half of ["Knockdown is when you fall over.", "Your Body is what soaks up damage."]) {
      const partial = scene({ ...GOOD, "a rule to look up": { ...GOOD["a rule to look up"], reply: half } });
      await referenceScene(partial.ctx);
      expect(partial.ok("the answer says what the book says about knockdown")).toBe(false);
    }
    for (const reply of ["Knockdown is when damage beats Body (PDF page 111).", "Knockdown, Body, see page 111.", "Knockdown vs Body, p. 111."]) {
      const paged = scene({ ...GOOD, "a rule to look up": { ...GOOD["a rule to look up"], reply } });
      await referenceScene(paged.ctx);
      expect(paged.ok("the GM does not give a book or page number")).toBe(false);
    }
  });

  it("skips the rule question, saying so, when the books are not indexed", async () => {
    const s = scene(GOOD, { booksIndexed: false });
    await referenceScene(s.ctx);
    expect(s.asked).not.toContain("a rule to look up");
    expect(s.notes[0]).toContain("rulebooks are not indexed");
    expect(s.results.filter((r) => !r.ok)).toEqual([]);
  });

  it("fails a GM that makes up a weapon but never adds it to the list, and does not ask about it again", async () => {
    const s = scene({ ...GOOD, "a weapon the books do not have": { reply: "The Executioner hits hard." } });
    await referenceScene(s.ctx);
    expect(s.ok("the GM adds the new weapon to the table's list")).toBe(false);
    expect(s.ok("the list has it, as the GM's own and confirmed")).toBe(false);
    expect(s.asked).not.toContain("the weapon again");
  });

  it("fails an entry that is from the web or unconfirmed, or has no numbers", async () => {
    for (const bad of [entry({ source: { kind: "web" } }), entry({ confirmed: false }), entry({ stats: {} })]) {
      const s = scene({ ...GOOD, "a weapon the books do not have": { ...GOOD["a weapon the books do not have"], save: bad } });
      await referenceScene(s.ctx);
      expect(s.results.some((r) => !r.ok)).toBe(true);
    }
    const noStats = scene({ ...GOOD, "a weapon the books do not have": { ...GOOD["a weapon the books do not have"], save: entry({ stats: undefined }) } });
    await referenceScene(noStats.ctx);
    expect(noStats.ok("the entry has numbers")).toBe(false);
  });

  it("notes, and does not judge, whether the GM looked the weapon up again, and fails numbers that are not the list's", async () => {
    const guess = scene({ ...GOOD, "the weapon again": { reply: "It does 6 damage, availability 6R." } });
    await referenceScene(guess.ctx);
    expect(guess.results.filter((r) => !r.ok)).toEqual([]);
    expect(guess.notes.some((n) => n.includes("answered from the conversation, without a lookup"))).toBe(true);
    const looked = scene(GOOD);
    await referenceScene(looked.ctx);
    expect(looked.notes.some((n) => n.includes("looked the weapon up again"))).toBe(true);
    const other = scene({ ...GOOD, "the weapon again": { ...GOOD["the weapon again"], reply: "It does 4 damage, availability 2." } });
    await referenceScene(other.ctx);
    expect(other.ok("the answer gives the numbers the list has")).toBe(false);
  });

  it("does not try the web unless asked, and says so", async () => {
    const s = scene(GOOD);
    await referenceScene(s.ctx);
    expect(s.asked).not.toContain("a weapon only the web has");
    expect(s.notes.some((n) => n.includes("SHADOWRUN_CHECK_WEB=1"))).toBe(true);
  });

  const WEB = { reply: "The Shocker is a stun pistol.", calls: [call("lookup_reference", { queries: ["Defiance EX Shocker"], web: true })], save: entry({ id: "item-defiance-ex-shocker", name: "Defiance EX Shocker", source: { kind: "web", ref: "https://x.test" }, confirmed: false }) };

  it("when asked, passes a GM that asks for the web and has the find saved from the web and unconfirmed", async () => {
    const s = scene({ ...GOOD, "a weapon only the web has": WEB }, { web: true });
    await referenceScene(s.ctx);
    expect(s.results.filter((r) => !r.ok)).toEqual([]);
    expect(s.notes.some((n) => n.includes("the web entry, to check against your book"))).toBe(true);
  });

  it("when asked, fails a GM that does not ask for the web, and a find that is saved as confirmed or as the GM's own", async () => {
    const noWeb = scene({ ...GOOD, "a weapon only the web has": { ...WEB, calls: [call("lookup_reference", { queries: ["Shocker"] })] } }, { web: true });
    await referenceScene(noWeb.ctx);
    expect(noWeb.ok("the GM asks for the web, which it only does when the list and books lack it")).toBe(false);
    for (const save of [{ ...WEB.save, confirmed: true }, { ...WEB.save, source: { kind: "gm" as const } }]) {
      const s = scene({ ...GOOD, "a weapon only the web has": { ...WEB, save } }, { web: true });
      await referenceScene(s.ctx);
      expect(s.ok("what the web found is saved, from the web and not confirmed")).toBe(false);
    }
    const nothing = scene({ ...GOOD, "a weapon only the web has": { reply: "Don't know.", calls: WEB.calls } }, { web: true });
    await referenceScene(nothing.ctx);
    // Finding nothing is noted, not failed: the finder returns nothing for numbers it can only find for another edition.
    expect(nothing.results.filter((r) => !r.ok)).toEqual([]);
    expect(nothing.notes.some((n) => n.includes("the web found nothing usable"))).toBe(true);
  });
});
