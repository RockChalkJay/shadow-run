import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BooksSource } from "./books.js";
import { Catalog } from "./catalog.js";
import { Reference, type ReferenceFinder } from "./reference.js";

export * from "./books.js";
export * from "./catalog.js";
export * from "./prompts.js";
export * from "./reference.js";
export * from "./seed.js";
export * from "./types.js";
export * from "./weapon.js";
export * from "./webFinder.js";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

/** Where the table's list is kept: `reference/entries.json`, which git ignores. */
export const defaultReferenceDir = (env: NodeJS.ProcessEnv = process.env) => env.SHADOWRUN_REFERENCE ?? join(repoRoot, "reference");

/** The reference as the server and the real-model checks use it: the owner's list, and the books indexed by `npm run lore:index`. */
export function createReference(opts: { loreDir?: string | undefined; referenceDir?: string | undefined; finder?: ReferenceFinder | undefined } = {}): Reference {
  return new Reference({
    catalog: new Catalog(join(opts.referenceDir ?? defaultReferenceDir(), "entries.json")),
    books: new BooksSource(opts.loreDir),
    finder: opts.finder,
  });
}
