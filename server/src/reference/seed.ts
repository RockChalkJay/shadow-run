import { tmpdir } from "node:os";
import { join } from "node:path";
import { NewReferenceEntry, ReferenceSource } from "@shadow-run/shared";
import { runGmTurn, type GmTurnOptions } from "../gm/claudeProcess.js";
import { privateDir } from "../gm/privateDir.js";
import type { Catalog } from "./catalog.js";
import { terms } from "../game/lore.js";
import { CONFIRMED, DEFAULT_EDITION, promptFor, STAT_CHECK, TEXT_CHECKED, type PageType } from "./prompts.js";

/** Reads one page of a rulebook, flattened to text, and returns what the reader said about it: a JSON array of entries. */
export interface PageToRead {
  book: string;
  number: number;
  text: string;
  /** What sort of page it is, which decides what the reader is asked for; gear when not given. */
  type?: PageType;
}
export type PageReader = (page: PageToRead) => Promise<string>;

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

const count = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length;

/**
 * The pages of a book that look like the given sort of page, by words that only that sort has. Gear is the pages with prices. Vehicles
 * are those with the vehicle table headings (Hand, Pilot and Sensor, in capitals) and some prices. Non-player characters are those with two or more stat blocks, each of which
 * has a Skills and a Gear line. Places, factions and runs have no such mark, so none are found; name their pages with --pages.
 */
export function findPagesOfType(type: PageType, pages: readonly string[]): number[] {
  if (type === "gear") return findTablePages(pages);
  const found: number[] = [];
  pages.forEach((text, i) => {
    const hit =
      type === "vehicle"
        ? /\bHAND(LING)?\b/.test(text) && /\bPILOT\b/.test(text) && /\bSENSOR\b/.test(text) && count(text, /\d[\d,]*\s?¥/g) >= 3
        : type === "npc"
          ? count(text, /^skills:/gim) >= 2 && /\bgear:/i.test(text)
          : false;
    if (hit) found.push(i + 1);
  });
  return found;
}

const PLACEHOLDER = /^[—–-]+$/;

/** Why an entry is not taken, or null when the page backs it: its name is on the page, and each of its stats follows the name there. */
export function whyNotOnPage(entry: NewReferenceEntry, pageText: string, check: "beside" | "anywhere" = "beside"): string | null {
  const page = norm(pageText);
  const name = norm(entry.name);
  const at: number[] = [];
  for (let i = page.indexOf(name); i !== -1; i = page.indexOf(name, i + 1)) at.push(i);
  if (at.length === 0) return "its name is not on the page";
  const wanted = Object.values(entry.stats ?? {}).map((v) => norm(String(v))).filter((v) => v !== "" && !PLACEHOLDER.test(v));
  const follows = (from: number) => {
    if (check === "anywhere") return wanted.every((v) => page.includes(v));
    const after = page.slice(from, from + name.length + 260);
    return wanted.every((v) => after.includes(v));
  };
  return at.some(follows) ? null : check === "anywhere" ? "a number it gives is not on the page" : "a number it gives is not next to its name on the page";
}

/**
 * Why a reader's own words about an entry are not taken, or null when the page backs them: most of the words that carry meaning in the
 * text are on the page too. It does not prove a sentence is true; it stops a place, a faction or a plot hook the page never mentions.
 */
export function whyTextNotOnPage(text: string, pageText: string, minShare = 0.7): string | null {
  const wanted = [...new Set(terms(text))];
  if (wanted.length === 0) return null;
  const onPage = new Set(terms(pageText));
  // A text too short for a share has to be wholly on the page.
  const share = wanted.length < 3 ? 1 : minShare;
  return wanted.filter((w) => onPage.has(w)).length / wanted.length >= share ? null : "its text says things the page does not";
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
export async function readPage(read: PageReader, page: PageToRead): Promise<PageResult> {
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
    const type = page.type ?? "gear";
    const why = whyNotOnPage(parsed.data, page.text, STAT_CHECK[type]) ?? (TEXT_CHECKED.has(type) ? whyTextNotOnPage(parsed.data.text, page.text) : null);
    if (why) dropped.push({ name, why });
    else entries.push(parsed.data);
  }
  return { entries, dropped, unreadable: false };
}

export interface ReaderOptions {
  model?: string;
  effort?: GmTurnOptions["effort"];
  claudeBin?: string;
  workDir?: string;
  timeoutMs?: number;
  /** The edition named in the prompt; "6th Edition" when not given. */
  edition?: string;
}

/** A page reader that asks the `claude` CLI, on the owner's own login, with no tools at all: it only reads the text it is given. */
export function claudePageReader(opts: ReaderOptions = {}): PageReader {
  return async (page) => {
    const cwd = await privateDir(opts.workDir ?? join(tmpdir(), "shadow-run-reference"));
    let reply = "";
    for await (const event of runGmTurn({
      prompt: `${page.book}, PDF page ${page.number}:\n\n${page.text}`,
      cwd,
      systemPrompt: promptFor(page.type ?? "gear", opts.edition),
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
  /** Entries a book had that the list already has from a book of another edition, which were left as they were. */
  otherEdition: string[];
}

/** The edition a saved book entry was read as: the one in its reference, or the default when it has none. */
export function editionOf(ref: string | undefined): string {
  return /, edition (.+), PDF page \d+$/.exec(ref ?? "")?.[1] ?? DEFAULT_EDITION;
}

const sameEdition = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Reads the given pages of a book into the list. Entries from the rulebook are saved with their page and edition. Gear rows, whose
 * numbers were checked against the name, are saved as confirmed; the other sorts are saved as not yet confirmed, since the page text
 * cannot back them well enough. An entry the list already has is left alone, unless it came from the book (of the same edition) and
 * `refresh` is set; whatever the GM or the web put there, or a book of another edition, is never replaced, and the latter is reported.
 */
export async function seedPages(opts: {
  catalog: Catalog;
  read: PageReader;
  book: string;
  pages: ReadonlyMap<number, string>;
  type?: PageType;
  /** The edition of the book; the default edition when not given. */
  edition?: string;
  refresh?: boolean;
  onPage?: (number: number, result: PageResult, added: number) => void | Promise<void>;
  now?: () => Date;
}): Promise<SeedTotals> {
  const totals: SeedTotals = { pages: 0, added: 0, refreshed: 0, skipped: 0, dropped: 0, unreadable: [], otherEdition: [] };
  const type = opts.type ?? "gear";
  const edition = opts.edition ?? DEFAULT_EDITION;
  const tag = opts.edition ? `, edition ${opts.edition}` : "";
  // A reference too long for the list's schema would make the whole file unreadable, so it is refused before anything is read.
  const longest = Math.max(0, ...opts.pages.keys());
  const fits = ReferenceSource.safeParse({ kind: "book", ref: `${opts.book}${tag}, PDF page ${longest}` });
  if (!fits.success) throw new Error(`The book name and edition ("${opts.book}${tag}") are too long for a reference; shorten --edition or --book.`);
  for (const [number, text] of opts.pages) {
    totals.pages++;
    const result = await readPage(opts.read, { book: opts.book, number, text, ...(opts.type && { type: opts.type }) });
    if (result.unreadable) totals.unreadable.push(number);
    totals.dropped += result.dropped.length;
    let added = 0;
    for (const entry of result.entries) {
      const have = await opts.catalog.find(entry.name, entry.kind);
      const other = have?.source.kind === "book" && !sameEdition(editionOf(have.source.ref), edition);
      // A type saved as unconfirmed is confirmed by the owner's own reading, which a refresh must not undo.
      const checked = have?.confirmed === true && !CONFIRMED[type];
      if (have && (other || checked || !(opts.refresh && have.source.kind === "book"))) {
        totals.skipped++;
        if (other && opts.refresh) totals.otherEdition.push(`${have.name} (the list has it as ${editionOf(have.source.ref)}, this is ${edition})`);
        continue;
      }
      await opts.catalog.add(entry, { kind: "book", ref: `${opts.book}${tag}, PDF page ${number}` }, CONFIRMED[type], opts.now?.());
      if (have) totals.refreshed++;
      else totals.added++;
      added++;
    }
    await opts.onPage?.(number, result, added);
  }
  return totals;
}
