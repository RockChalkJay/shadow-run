import { sheetStats, type CharacterSheet, type SheetStats } from "@shadow-run/shared";
import { newMonitor } from "./damage.js";
import { defaultRuleset, type Ruleset } from "./ruleset.js";

/**
 * The boxes the record sheet works out from a character's numbers. They are not stored in a sheet, since they follow from it;
 * an export can print them for a reader, and an import ignores them.
 */
export interface DerivedValues extends SheetStats {
  physicalBoxes: number;
  stunBoxes: number;
  overflowBoxes: number;
}

/**
 * The record sheet's worked-out boxes: the attribute-only ones the screen shares (`sheetStats`), and the condition monitor the
 * game already uses for damage. The sheet's Movement and its Matrix and astral initiatives are not worked out here, because their
 * formulas have not been checked against the book.
 */
export function derivedValues(sheet: CharacterSheet, rules: Ruleset = defaultRuleset): DerivedValues {
  const monitor = newMonitor(sheet.attributes.body, sheet.attributes.willpower, rules);
  return {
    ...sheetStats(sheet),
    physicalBoxes: monitor.physicalBoxes,
    stunBoxes: monitor.stunBoxes,
    overflowBoxes: monitor.overflowBoxes,
  };
}
