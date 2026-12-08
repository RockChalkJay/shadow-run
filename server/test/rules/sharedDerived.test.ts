import { sheetStats } from "@shadow-run/shared";
import { describe, expect, it } from "vitest";
import { demoParty } from "../../src/game/demoParty.js";
import { derivedValues } from "../../src/rules/index.js";

const [kira] = demoParty as [(typeof demoParty)[0]];

// The attribute-only numbers live in the shared package so the screen shows the same ones an export prints.
describe("the sheet's stats, shared with the screen", () => {
  it("are the record sheet's worked-out numbers without the condition monitor", () => {
    expect(sheetStats(kira)).toEqual({
      initiative: { base: 9, dice: 1 },
      composure: 5,
      judgeIntentions: 7,
      memory: 6,
      liftCarry: 8,
      defenseRating: 5,
      unarmedAttackRating: 9,
    });
  });

  it("agree with what an export prints", () => {
    expect(derivedValues(kira)).toMatchObject(sheetStats(kira));
  });
});
