import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import MiniSearch from "minisearch";
import { NewReferenceEntry, ReferenceEntry, type ReferenceKind, type ReferenceSource as Source } from "@shadow-run/shared";
import { normalize } from "../game/lore.js";
import type { ReferenceHit, ReferenceSource } from "./types.js";
import { z } from "zod";

const File = z.object({ version: z.literal(1), entries: z.array(ReferenceEntry) });

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "entry";
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const statsText = (stats: ReferenceEntry["stats"]) => Object.entries(stats ?? {}).map(([k, v]) => `${k} ${v}`).join(", ");

/** An entry as the GM reads it: its name, what it is, how far to trust it, its text and its numbers. */
export function describeEntry(e: ReferenceEntry): string {
  const trust = e.confirmed
    ? ""
    : e.source.kind === "web"
      ? "; from the web, not yet confirmed, and may be wrong or for another edition"
      : e.source.kind === "book"
        ? "; read from a book by the game and not yet confirmed: check it against the book if it matters"
        : "; not yet confirmed";
  const stats = statsText(e.stats);
  return `${e.name} (${e.kind}${e.category ? `, ${e.category}` : ""}${trust}): ${e.text}${stats ? ` Stats: ${stats}.` : ""}`;
}

/**
 * The table's own list of gear, spells, places and more: one file the owner can read and edit by hand, which the GM adds to as it
 * plays and which anything found on the web is saved into. The file is read again when it changes on disk.
 */
export class Catalog implements ReferenceSource {
  private entries: ReferenceEntry[] = [];
  private search_: MiniSearch | undefined;
  private loadedAt: number | undefined;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(readonly file: string) {}

  /** Runs `job` after every earlier change has finished, whether or not it succeeded. */
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.chain.then(job, job);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<void> {
    let modified: number | undefined;
    try {
      modified = (await stat(this.file)).mtimeMs;
    } catch {
      modified = undefined;
    }
    if (this.search_ && this.loadedAt === modified) return;
    if (modified === undefined) {
      this.entries = [];
    } else {
      const text = await readFile(this.file, "utf8");
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch (err) {
        throw new Error(`${this.file} is not valid JSON; fix it or move it aside to start the list over: ${(err as Error).message}`);
      }
      const parsed = File.safeParse(raw);
      if (!parsed.success) throw new Error(`${this.file} is not a valid reference list; fix it or move it aside to start over: ${z.prettifyError(parsed.error)}`);
      this.entries = parsed.data.entries;
    }
    this.loadedAt = modified;
    this.search_ = new MiniSearch({
      fields: ["name", "category", "kind", "text", "stats"],
      idField: "id",
      searchOptions: { boost: { name: 4, category: 2 } },
      processTerm: (term) => normalize(term),
    });
    this.search_.addAll(this.entries.map((e, id) => ({ id, name: e.name, category: e.category ?? "", kind: e.kind, text: e.text, stats: statsText(e.stats) })));
  }

  async all(): Promise<ReferenceEntry[]> {
    await this.load();
    return [...this.entries];
  }

  /** The entry of that name and kind, if the list has it. */
  async find(name: string, kind?: ReferenceKind): Promise<ReferenceEntry | undefined> {
    await this.load();
    return this.entries.find((e) => sameName(e.name, name) && (kind === undefined || e.kind === kind));
  }

  async search(query: string, opts: { kind?: ReferenceKind | undefined }): Promise<ReferenceHit[]> {
    await this.load();
    const found = this.search_!.search(query, { combineWith: "OR", ...(opts.kind && { filter: (r) => this.entries[r.id as number]!.kind === opts.kind }) });
    return found.slice(0, 3).map((hit) => {
      const e = this.entries[hit.id as number]!;
      return { key: e.id, label: "the table's list", text: describeEntry(e) };
    });
  }

  /**
   * Adds an entry, or replaces the one of that name and kind (keeping its place in the list). What is written is checked first, and the
   * file is replaced in one step, so a failure never leaves half a list.
   */
  add(entry: NewReferenceEntry, source: Source, confirmed: boolean, now: Date = new Date()): Promise<ReferenceEntry> {
    return this.enqueue(async () => {
      const checked = NewReferenceEntry.parse(entry);
      await this.load();
      const at = this.entries.findIndex((e) => sameName(e.name, checked.name) && e.kind === checked.kind);
      const taken = new Set(this.entries.map((e) => e.id));
      let id = `${checked.kind}-${slug(checked.name)}`;
      for (let n = 2; at === -1 && taken.has(id); n++) id = `${checked.kind}-${slug(checked.name)}-${n}`;
      const saved: ReferenceEntry = { ...checked, id: at === -1 ? id : this.entries[at]!.id, source, confirmed, added: now.toISOString() };
      const entries = at === -1 ? [...this.entries, saved] : this.entries.map((e, i) => (i === at ? saved : e));
      await mkdir(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`);
      await rename(tmp, this.file);
      this.loadedAt = undefined;
      return saved;
    });
  }
}
