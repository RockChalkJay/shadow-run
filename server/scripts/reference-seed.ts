// Fills the table's list (reference/entries.json) from the tables in your rulebooks: weapons, armor, gear, cyberware and the like (pages with prices).
// --type says what sort of page to read: gear (the default), vehicle, npc, setting or story. Each has its own prompt. Gear, vehicle and npc
// pages are found by their marks; places, factions and runs have none, so name their pages with --pages. Spells are not chosen by default,
// since their text cannot tie a number to its name; name their pages with --pages to try them.
// A model reads each table page once and lists what is on it; the game keeps only what the page itself backs (the name is on the
// page, and each number is next to it), saves each entry with its page, and never replaces what the GM or the web put in the list.
// It spends your Claude plan's usage, one call for each page, so it only shows what it would read until you say --run.
//
//   npm run reference:seed                          show the pages it would read, and what they hold
//   npm run reference:seed -- --run                 read them (the first run reads every table page it finds)
//   npm run reference:seed -- --run --pages 254-256,262    read only these pages (of every book, or of --book)
//   npm run reference:seed -- --run --refresh       read the pages again, replacing entries that came from a rulebook
//   npm run reference:seed -- --run --again         read pages that an earlier run already read
//   npm run reference:seed -- --run --type vehicle        read the pages that hold vehicle and drone tables
//   npm run reference:seed -- --run --type npc --pages 208-210    read NPC stat blocks on these pages
//   --book "6e 2019"      only the book whose name has these words      --model haiku     a cheaper reader
//
// Run `npm run lore:index` first: it reads the books' text from there.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { defaultLoreDir } from "../src/config.js";
import { loadLoreBooks } from "../src/game/lore.js";
import { Catalog, claudePageReader, defaultReferenceDir, findPagesOfType, pagesLeft, PAGE_TYPES, seedPages, type PageType } from "../src/reference/index.js";

const OPTIONS = {
  run: { type: "boolean", default: false },
  pages: { type: "string" },
  book: { type: "string" },
  type: { type: "string", default: "gear" },
  edition: { type: "string" },
  refresh: { type: "boolean", default: false },
  again: { type: "boolean", default: false },
  model: { type: "string", default: process.env.SHADOWRUN_REFERENCE_SEED_MODEL ?? "sonnet" },
} as const;

const { values } = (() => {
  try {
    return parseArgs({ options: OPTIONS });
  } catch (err) {
    // A mistyped option (--ru for --run) is a mistake to name, not a stack trace.
    console.error(`${err instanceof Error ? err.message.split("\n")[0] : err}\nThe options are: ${Object.keys(OPTIONS).map((o) => `--${o}`).join(", ")}. Run with none to see what would be read.`);
    process.exit(1);
  }
})();

/** "254-256,262" as page numbers. */
function pageList(spec: string): number[] {
  return spec.split(",").flatMap((part) => {
    const [from, to = from] = part.trim().split("-").map(Number);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from! < 1 || to! < from!) throw new Error(`"${part}" is not a page or a range of pages (such as 254-256)`);
    return Array.from({ length: to! - from! + 1 }, (_, i) => from! + i);
  });
}

async function main() {
  if (!PAGE_TYPES.includes(values.type as PageType)) throw new Error(`--type is one of ${PAGE_TYPES.join(", ")}, not "${values.type}"`);
  const type = values.type as PageType;
  if (!values.pages && (type === "setting" || type === "story")) throw new Error(`Pages of type ${type} have no mark to find them by; name them with --pages.`);
  const books = (await loadLoreBooks(defaultLoreDir())).filter((b) => !values.book || b.book.toLowerCase().includes(values.book.toLowerCase()));
  if (books.length === 0) {
    console.error("No books are indexed (or none match --book). Run npm run lore:index first.");
    process.exit(1);
  }
  const dir = defaultReferenceDir();
  const catalog = new Catalog(join(dir, "entries.json"));
  const progressFile = join(dir, "seed-progress.json");
  const progress: Record<string, number[]> = await readFile(progressFile, "utf8").then((t) => JSON.parse(t) as Record<string, number[]>, () => ({}));
  const save = async () => {
    await mkdir(dirname(progressFile), { recursive: true });
    await writeFile(`${progressFile}.tmp`, `${JSON.stringify(progress, null, 2)}\n`);
    await rename(`${progressFile}.tmp`, progressFile);
  };

  // Gear keeps its old key, so earlier runs still count; another type is read separately, since a page may hold both.
  const progressKey = (book: string) => (type === "gear" ? book : `${book} [${type}]`);
  const plan = books.map((b) => {
    const wanted = values.pages ? pageList(values.pages).filter((n) => n <= b.pages.length) : findPagesOfType(type, b.pages);
    // A refresh reads its pages again: pages an earlier run read would otherwise be skipped before the reader was asked.
    const todo = pagesLeft(wanted, progress[progressKey(b.book)] ?? [], values.again || values.refresh);
    return { book: b, wanted, todo, chars: todo.reduce((sum, n) => sum + (b.pages[n - 1]?.length ?? 0), 0) };
  });
  for (const p of plan) console.log(`${p.book.book}: ${p.todo.length} page(s) to read of ${p.wanted.length} chosen (${Math.round(p.chars / 1000)}k characters): ${p.todo.join(", ") || "none"}`);
  const calls = plan.reduce((sum, p) => sum + p.todo.length, 0);
  if (!values.run) {
    console.log(`\nThat would be ${calls} model call(s) on ${values.model}, one for each page. Nothing was read. Add --run to read them.`);
    return;
  }

  const read = claudePageReader({ model: values.model, ...(values.edition && { edition: values.edition }), ...(process.env.CLAUDE_BIN && { claudeBin: process.env.CLAUDE_BIN }) });
  let all = { added: 0, refreshed: 0, skipped: 0, dropped: 0 };
  const otherEdition: string[] = [];
  const unreadable: string[] = [];
  for (const p of plan) {
    const pages = new Map(p.todo.map((n) => [n, p.book.pages[n - 1] ?? ""] as const));
    const totals = await seedPages({
      catalog,
      read,
      book: p.book.book,
      type,
      ...(values.edition && { edition: values.edition }),
      pages,
      refresh: values.refresh,
      onPage: async (number, result, added) => {
        console.log(`  PDF page ${number}: ${result.unreadable ? "could not read the reply" : `${added} saved, ${result.entries.length - added} already there, ${result.dropped.length} left out`}`);
        for (const d of result.dropped) console.log(`      left out ${d.name}: ${d.why}`);
        if (!result.unreadable) {
          progress[progressKey(p.book.book)] = [...new Set([...(progress[progressKey(p.book.book)] ?? []), number])];
          await save();
        }
      },
    });
    all = { added: all.added + totals.added, refreshed: all.refreshed + totals.refreshed, skipped: all.skipped + totals.skipped, dropped: all.dropped + totals.dropped };
    unreadable.push(...totals.unreadable.map((n) => `${p.book.book} p. ${n}`));
    otherEdition.push(...totals.otherEdition);
  }
  console.log(`\nSaved ${all.added} new entries (${all.refreshed} refreshed, ${all.skipped} already there), left out ${all.dropped} the page did not back, in ${join(dir, "entries.json")}.`);
  if (unreadable.length > 0) console.log(`Could not read the reply for: ${unreadable.join(", ")}. Run again to try them once more.`);
  if (otherEdition.length > 0) console.log(`Kept as they were, from another edition (not replaced):\n  ${otherEdition.join("\n  ")}`);
  if (type !== "gear" && all.added + all.refreshed > 0) console.log(`Entries of type ${type} are saved as not yet confirmed: the page text cannot back them well enough. Read them, and set "confirmed": true in the list when they are right.`);
  console.log("Spot-check a few entries against the book: each has its page in `source.ref`.");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
