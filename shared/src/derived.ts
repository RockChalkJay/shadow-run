import type { CharacterSheet } from "./sheet.js";

/** The record sheet's worked-out numbers that follow from the attributes alone, so the screen and an export show the same ones. */
export interface SheetStats {
  /** Reaction + Intuition; the character also rolls `dice` D6 and adds them. */
  initiative: { base: number; dice: number };
  /** Willpower + Charisma. */
  composure: number;
  /** Willpower + Intuition. */
  judgeIntentions: number;
  /** Logic + Intuition. */
  memory: number;
  /** Body + Willpower, the pool for a Lift/Carry test. */
  liftCarry: number;
  /** Body + the rating of the primary armor; Body alone when none is marked primary. */
  defenseRating: number;
  /** Reaction + Strength, at the Close range. */
  unarmedAttackRating: number;
}

/**
 * Composure, Judge Intentions, Memory and Lift/Carry are the core rulebook's attribute-only tests (printed pp. 67-68), Defense
 * Rating is Body plus armor rating and unarmed Attack Rating is Reaction + Strength (p. 67).
 */
export function sheetStats(sheet: CharacterSheet): SheetStats {
  const a = sheet.attributes;
  const armor = (sheet.armor ?? []).find((piece) => piece.primary)?.rating ?? 0;
  return {
    initiative: { base: a.reaction + a.intuition, dice: sheet.initiativeDice },
    composure: a.willpower + a.charisma,
    judgeIntentions: a.willpower + a.intuition,
    memory: a.logic + a.intuition,
    liftCarry: a.body + a.willpower,
    defenseRating: a.body + armor,
    unarmedAttackRating: a.reaction + a.strength,
  };
}
