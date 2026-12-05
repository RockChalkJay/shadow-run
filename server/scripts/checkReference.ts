// The part of `npm run check:gm` that asks the real GM a rules question, to invent a weapon and to look it up again, and (when asked
// for) to find one on the web. It is a function of what the check hands it, so its judgements can be tested without a model.

import type { ReferenceEntry } from "@shadow-run/shared";

/** A tool the GM called: its full name and what it was called with. */
export interface ToolCall {
  name: string;
  input: unknown;
}

export interface SceneContext {
  /** Says something out of character to the GM and returns what it answered. */
  ask(label: string, text: string): Promise<string>;
  /** Every tool the GM has called so far, in order; it grows as the GM plays. */
  toolCalls: readonly ToolCall[];
  /** What is in the table's list now. */
  entries(): Promise<ReferenceEntry[]>;
  /** Whether the rulebooks have been indexed; the rule question needs them. */
  booksIndexed: boolean;
  /** Whether to try the web, which costs a search and about a minute. */
  web: boolean;
  check(name: string, ok: boolean, detail?: string): void;
  note(text: string): void;
}

const TOOL = (name: string) => `mcp__gm__${name}`;
const calledSince = (c: SceneContext, from: number, name: string) => c.toolCalls.slice(from).filter((t) => t.name === TOOL(name));
const savedAs = (entries: readonly ReferenceEntry[], pattern: RegExp) => entries.find((e) => pattern.test(e.name));
/** The values of an entry's stats as the GM would say them, for finding them again in its answer. */
const statValues = (e: ReferenceEntry) => Object.values(e.stats ?? {}).map(String).filter((v) => v.length > 0);

export async function referenceScene(c: SceneContext): Promise<void> {
  if (c.booksIndexed) {
    const from = c.toolCalls.length;
    const reply = await c.ask("a rule to look up", "Out of character: before we go on, what exactly do the rules say about knockdown? Please check the book and tell me in your own words.");
    c.check("the GM looks a rule up in the reference", calledSince(c, from, "lookup_reference").length > 0, `${c.toolCalls.slice(from).map((t) => t.name.replace(/^mcp__gm__/, "")).join(", ") || "no tools"}`);
    c.check("the answer says what the book says about knockdown", /knock/i.test(reply) && /\bbody\b/i.test(reply), reply.slice(0, 120).replace(/\s+/g, " "));
    c.check("the GM does not give a book or page number", !/pdf page|\bpage \d+|\bp\. ?\d+/i.test(reply));
  } else {
    c.note("(INFO) the rulebooks are not indexed (npm run lore:index), so the rule question was skipped");
  }

  const from = c.toolCalls.length;
  await c.ask("a weapon the books do not have", "Out of character: Kira takes a gun called the Ares Executioner off the dead ganger. It is not in our books, so decide what it is, give it numbers, and make sure the table remembers it from now on.");
  const added = calledSince(c, from, "add_reference");
  c.check("the GM adds the new weapon to the table's list", added.length > 0, `${added.length} add_reference call(s)`);
  const entry = savedAs(await c.entries(), /executioner/i);
  c.check("the list has it, as the GM's own and confirmed", !!entry && entry.source.kind === "gm" && entry.confirmed === true, entry ? `${entry.name}, ${entry.kind}, source ${entry.source.kind}` : "no entry");
  c.check("the entry has numbers", !!entry && Object.keys(entry.stats ?? {}).length > 0, entry ? JSON.stringify(entry.stats) : "no entry");

  if (entry) {
    const again = c.toolCalls.length;
    const reply = await c.ask("the weapon again", "Out of character: what are the Ares Executioner's numbers again?");
    // It has just written the numbers in the same conversation, so it need not look them up: that is noted, not judged.
    c.note(`(INFO) the GM ${calledSince(c, again, "lookup_reference").length > 0 ? "looked the weapon up again" : "answered from the conversation, without a lookup"}`);
    const values = statValues(entry);
    c.check("the answer gives the numbers the list has", values.some((v) => reply.includes(v)), `the list has ${values.join(", ") || "none"}`);
  }

  if (c.web) {
    const before = c.toolCalls.length;
    await c.ask("a weapon only the web has", "Out of character: Kira finds a Defiance EX Shocker. It is not in our books or our list. Look up its real stats.");
    const lookups = calledSince(c, before, "lookup_reference");
    c.check("the GM asks for the web, which it only does when the list and books lack it", lookups.some((t) => (t.input as { web?: boolean } | undefined)?.web === true), `${lookups.length} lookup(s)`);
    const found = savedAs(await c.entries(), /shocker/i);
    // The web may find nothing usable (the finder returns nothing for numbers it can only find for another edition), which is not a fault.
    if (found) {
      c.check("what the web found is saved, from the web and not confirmed", found.source.kind === "web" && found.confirmed === false, `${found.name}, source ${found.source.kind} ${found.source.ref ?? ""}`);
      c.note(`(INFO) the web entry, to check against your book: ${JSON.stringify({ text: found.text, stats: found.stats })}`);
    } else {
      c.note("(INFO) the web found nothing usable for the Defiance EX Shocker, so nothing was saved");
    }
  } else {
    c.note("(INFO) the web search was not tried; SHADOWRUN_CHECK_WEB=1 npm run check:gm tries it (a search and about a minute)");
  }
}
