import { describe, expect, it } from "vitest";
import { payFigures } from "../../scripts/check-continuity.js";

describe("payFigures, which check:continuity uses to compare the pay between sessions", () => {
  it("reads pay written in digits, with or without commas, a currency or a k", () => {
    expect(payFigures("It pays 8,000 nuyen each.")).toEqual([8000]);
    expect(payFigures("¥12000 up front")).toEqual([12000]);
    expect(payFigures("8k each, 4k now")).toEqual([8000, 4000]);
    expect(payFigures("8 thousand each")).toEqual([8000]);
  });

  it("reads pay written in words, as the real GM wrote it", () => {
    expect(payFigures("He taps the case. \"Eight thousand each, sixteen total. Four thousand each up front.\"")).toEqual([8000, 4000]);
    expect(payFigures("eighteen thousand, or twenty-five thousand, or a thousand")).toEqual([18000, 25000, 1000]);
    expect(payFigures("two hundred thousand for the lot")).toEqual([200000]);
  });

  it("leaves out small numbers, so dice and minutes are not taken for pay", () => {
    expect(payFigures("Roll eight dice; you have ten minutes and 3 exits.")).toEqual([]);
  });

  it("does not read one figure inside another", () => {
    expect(payFigures("13,000 nuyen")).toEqual([13000]);
    expect(payFigures("13,000 nuyen")).not.toContain(3000);
    expect(payFigures("a freight thousand miles long")).toEqual([]);
  });
});
