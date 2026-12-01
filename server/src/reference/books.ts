import type { ReferenceKind } from "@shadow-run/shared";
import { loadLoreBooks, LoreIndex, LORE_PASSAGES } from "../game/lore.js";
import type { ReferenceHit, ReferenceSource } from "./types.js";

/** The owner's rulebooks, as indexed by `npm run lore:index`. They are read when first asked for, and looked for again until found. */
export class BooksSource implements ReferenceSource {
  private index: Promise<LoreIndex | null> | undefined;

  constructor(private readonly dir: string | undefined) {}

  async search(query: string, _opts: { kind?: ReferenceKind | undefined }): Promise<ReferenceHit[] | null> {
    this.index ??= this.dir ? loadLoreBooks(this.dir).then((books) => (books.length > 0 ? new LoreIndex(books) : null)) : Promise.resolve(null);
    const index = await this.index;
    // Not found yet: the table may index the books while the server runs, so ask the folder again next time.
    if (!index) {
      this.index = undefined;
      return null;
    }
    return index.search(query, LORE_PASSAGES).map((p) => ({ key: `${p.book}\u0000${p.page}`, label: `${p.book}, PDF page ${p.page}`, text: p.text, book: p.book, page: p.page }));
  }
}
