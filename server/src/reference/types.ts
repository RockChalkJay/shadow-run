import type { ReferenceKind } from "@shadow-run/shared";

/** One thing a source found: what to show the GM, and enough to tell it from the same thing found by another wording. */
export interface ReferenceHit {
  /** Names the thing within its source, so two wordings that find it count once. */
  key: string;
  /** Where it is from, as the GM is shown it: "the table's list", or a rulebook and its PDF page. */
  label: string;
  text: string;
  /** For the rulebooks only: which book and page, for the evaluation and for tests. */
  book?: string;
  page?: number;
}

/** Somewhere the table's reference can come from. Sources are searched, and never trusted to act. */
export interface ReferenceSource {
  /** The best hits for one wording of a question, best first. `null` when the source is not available at all. */
  search(query: string, opts: { kind?: ReferenceKind | undefined }): Promise<ReferenceHit[] | null>;
}
