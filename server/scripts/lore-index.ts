// Reads the rulebooks in docs/rules/ into plain text, a page at a time, for the GM's `lookup_reference` tool. The text goes in
// docs/rules/.text/, which git ignores along with the books, so nothing from them is ever committed or published.
//
//   npm run lore:index
//   SHADOWRUN_RULES=/path/to/books npm run lore:index     to read books from another folder
//
// It needs `pdftotext` (poppler: `brew install poppler`). Run it again after adding or changing a book.

import { execFile } from "node:child_process";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { loreFileName, type LoreBook } from "../src/game/lore.js";

const run = promisify(execFile);
const rulesDir = process.env.SHADOWRUN_RULES ?? fileURLToPath(new URL("../../docs/rules/", import.meta.url));
const outDir = join(rulesDir, ".text");

/** The book's own title if its PDF has one, otherwise its file name made readable. */
async function bookName(file: string): Promise<string> {
  try {
    const { stdout } = await run("pdfinfo", [file]);
    const title = /^Title:\s*(.+)$/m.exec(stdout)?.[1]?.trim();
    if (title) return title;
  } catch {
    // No pdfinfo or no title: fall back to the file name.
  }
  return basename(file, ".pdf").replace(/[-_]+/g, " ").replace(/\bpdf free\b/i, "").trim();
}

async function main() {
  const pdfs = (await readdir(rulesDir).catch(() => [] as string[])).filter((n) => n.toLowerCase().endsWith(".pdf")).sort();
  if (pdfs.length === 0) {
    console.error(`No PDF files in ${rulesDir}. Put your rulebooks there first.`);
    process.exit(1);
  }
  await mkdir(outDir, { recursive: true });
  const kept = new Set<string>();
  for (const name of pdfs) {
    const file = join(rulesDir, name);
    let text: string;
    try {
      // Reading order, so two columns do not interleave; pages are separated by form feeds.
      ({ stdout: text } = await run("pdftotext", ["-enc", "UTF-8", file, "-"], { maxBuffer: 256 * 1024 * 1024 }));
    } catch (err) {
      console.error(`Could not read ${name} with pdftotext: ${(err as Error).message}\nInstall it with: brew install poppler`);
      process.exit(1);
    }
    const pages = text.split("\f");
    if (pages.at(-1)?.trim() === "") pages.pop();
    const book: LoreBook = { book: await bookName(file), pages: pages.map((p) => p.replace(/[ \t]+\n/g, "\n").trim()) };
    const out = loreFileName(book.book);
    await writeFile(join(outDir, out), JSON.stringify(book));
    kept.add(out);
    const empty = book.pages.filter((p) => p === "").length;
    console.log(`${book.book}: ${book.pages.length} pages${empty > 0 ? ` (${empty} with no text, such as pictures)` : ""} -> .text/${out}`);
  }
  // A book that was removed or renamed no longer answers.
  for (const old of (await readdir(outDir)).filter((n) => n.endsWith(".json") && !kept.has(n))) await rm(join(outDir, old));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
