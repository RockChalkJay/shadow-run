import { tmpdir } from "node:os";
import { join } from "node:path";
import { NewReferenceEntry } from "@shadow-run/shared";
import { runGmTurn, type GmTurnOptions } from "../gm/claudeProcess.js";
import { privateDir } from "../gm/privateDir.js";
import type { Catalog } from "./catalog.js";

/** Reads one page of a rulebook, flattened to text, and returns what the reader said about it: a JSON array of entries. */
export type PageReader = (page: { book: string; number: number; text: string }) => Promise<string>;

/** Text as it is compared: lower case, one kind of quote and of dash (a reader may write a hyphen where the book has a dash), one space. */
const norm = (text: string) => text.toLowerCase().replace(/[‘’`]/g, "'").replace(/[“”]/g, '"').replace(/[—–‑]/g, "-").replace(/\s+/g, " ").trim();

/**
 * The pages of a book that look like tables of things with prices (weapons, armor, gear, cyberware...): rows of a name followed by its
 * numbers, which the page text keeps in order. It is a net, not a judgement: a reader decides what is on a page. Spell lists and
 * vehicle blocks are left out on purpose, because their text comes out with names and numbers apart, so a number cannot be tied to
 * its name; name those pages with --pages if you want them tried, and they are checked the same way.
 */
export function findTablePages(pages: readonly string[], minPrices = 8): number[] {
  const found: number[] = [];
  pages.forEach((text, i) => {
    if ((text.match(/\d[\d,]*\s?¥/g) ?? []).length >= minPrices) found.push(i + 1);
  });
  return found;
}

const PLACEHOLDER = /^[—–-]+$/;

/** Why an entry is not taken, or null when the page backs it: its name is on the page, and each of its stats follows the name there. */
export function whyNotOnPage(entry: NewReferenceEntry, pageText: string): string | null {
  const page = norm(pageText);
  const name = norm(entry.name);
  const at: number[] = [];
  for (let i = page.indexOf(name); i !== -1; i = page.indexOf(name, i + 1)) at.push(i);
  if (at.length === 0) return "its name is not on the page";
  const wanted = Object.values(entry.stats ?? {}).map((v) => norm(String(v))).filter((v) => v !== "" && !PLACEHOLDER.test(v));
  const follows = (from: number) => {
    const after = page.slice(from, from + name.length + 260);
    return wanted.every((v) => after.includes(v));
  };
  return at.some(follows) ? null : "a number it gives is not next to its name on the page";
}

/** The first JSON array in a reply, which may be in a code fence or among a few words; an empty list when there is none. */
export function arrayIn(reply: string): unknown[] | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(reply)?.[1] ?? reply;
  const start = fenced.indexOf("[");
  const end = fenced.lastIndexOf("]");
  if (start === -1 || end < start) return null;
  try {
    const parsed: unknown = JSON.parse(fenced.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export interface PageResult {
  /** What the page backs. */
  entries: NewReferenceEntry[];
  /** What was said but not taken, and why. */
  dropped: Array<{ name: string; why: string }>;
  /** The reader's answer could not be read as a list, after a second try. */
  unreadable: boolean;
}

/** Reads one page and keeps only the entries that are in the right shape and that the page itself backs. */
export async function readPage(read: PageReader, page: { book: string; number: number; text: string }): Promise<PageResult> {
  let list: unknown[] | null = null;
  for (let attempt = 0; attempt < 2 && list === null; attempt++) list = arrayIn(await read(page));
  if (list === null) return { entries: [], dropped: [], unreadable: true };
  const entries: NewReferenceEntry[] = [];
  const dropped: PageResult["dropped"] = [];
  for (const item of list) {
    const parsed = NewReferenceEntry.safeParse(item);
    const name = typeof (item as { name?: unknown } | null)?.name === "string" ? (item as { name: string }).name : "(no name)";
    if (!parsed.success) {
      dropped.push({ name, why: "it is not in the shape of an entry" });
      continue;
    }
    const why = whyNotOnPage(parsed.data, page.text);
    if (why) dropped.push({ name, why });
    else entries.push(parsed.data);
  }
  return { entries, dropped, unreadable: false };
}

const SYSTEM_PROMPT = `You read one page of a Shadowrun 6th Edition rulebook, flattened to plain text, and list the things on it that have stats in a table or a stat block: weapons, armor, gear and accessories, cyberware, bioware, programs, vehicles, drones, spells, adept powers. Reply with ONLY a JSON array, one object for each, and nothing else. Keep the text field to the sort of thing it is ("A heavy pistol.", "Light armor.") and add nothing the page does not say:

[{"kind": "item" | "spell" | "vehicle" | "other", "category": "weapon" | "armor" | "cyberware" | "drone" | "spell" | ..., "name": "...", "text": "a short description from the page, or what sort of thing it is if the page says nothing more", "stats": {"damageValue": "3P", "modes": "SA/BF", "attackRatings": "10/10/8/-/-", "ammo": "15(c)", "availability": "2(L)", "cost": "750¥"}}]

Use only what the page says, and copy every number exactly as written. Name the stats as the table's column headings, in camelCase. A row you cannot read with confidence is left out, not guessed. Reply [] when the page has no such things.`;

export interface ReaderOptions {
  model?: string;
  effort?: GmTurnOptions["effort"];
  claudeBin?: string;
  workDir?: string;
  timeoutMs?: number;
}

/** A page reader that asks the `claude` CLI, on the owner's own login, with no tools at all: it only reads the text it is given. */
export function claudePageReader(opts: ReaderOptions = {}): PageReader {
  return async (page) => {
    const cwd = await privateDir(opts.workDir ?? join(tmpdir(), "shadow-run-reference"));
    let reply = "";
    for await (const event of runGmTurn({
      prompt: `${page.book}, PDF page ${page.number}:\n\n${page.text}`,
      cwd,
      systemPrompt: SYSTEM_PROMPT,
      model: opts.model ?? "sonnet",
      effort: opts.effort ?? "low",
      tools: [],
      ...(opts.claudeBin && { claudeBin: opts.claudeBin }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 240_000),
    })) {
      if (event.type === "text") reply += event.text;
      else if (event.type === "error") throw new Error(event.message);
    }
    return reply;
  };
}

/** The pages still to read: those chosen that an earlier run has not read, unless `redo` asks for them all again. */
export function pagesLeft(chosen: readonly number[], done: readonly number[], redo: boolean): number[] {
  const had = new Set(redo ? [] : done);
  return chosen.filter((n) => !had.has(n));
}

export interface SeedTotals {
  pages: number;
  added: number;
  refreshed: number;
  skipped: number;
  dropped: number;
  unreadable: number[];
}

/**
 * Reads the given pages of a book into the list. Entries from the rulebook are saved with their page, as confirmed (they are the
 * owner's own book, and each was checked against its page). An entry the list already has is left alone, unless it came from the book
 * and `refresh` is set; whatever the GM or the web put there is never replaced.
 */
export async function seedPages(opts: {
  catalog: Catalog;
  read: PageReader;
  book: string;
  pages: ReadonlyMap<number, string>;
  refresh?: boolean;
  onPage?: (number: number, result: PageResult, added: number) => void | Promise<void>;
  now?: () => Date;
}): Promise<SeedTotals> {
  const totals: SeedTotals = { pages: 0, added: 0, refreshed: 0, skipped: 0, dropped: 0, unreadable: [] };
  for (const [number, text] of opts.pages) {
    totals.pages++;
    const result = await readPage(opts.read, { book: opts.book, number, text });
    if (result.unreadable) totals.unreadable.push(number);
    totals.dropped += result.dropped.length;
    let added = 0;
    for (const entry of result.entries) {
      const have = await opts.catalog.find(entry.name, entry.kind);
      if (have && !(opts.refresh && have.source.kind === "book")) {
        totals.skipped++;
        continue;
      }
      await opts.catalog.add(entry, { kind: "book", ref: `${opts.book}, PDF page ${number}` }, true, opts.now?.());
      if (have) totals.refreshed++;
      else totals.added++;
      added++;
    }
    await opts.onPage?.(number, result, added);
  }
  return totals;
}
