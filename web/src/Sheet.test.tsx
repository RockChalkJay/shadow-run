import { CharacterSheet, type CharacterView, type EdgeView } from "@shadow-run/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import example from "../../docs/character-example.json";
import { SheetDialog } from "./Sheet";

// Razor: an ork adept with every section of the sheet filled in, as the docs show him.
const razor = CharacterSheet.parse(example);
const minimal = CharacterSheet.parse({ version: 1, id: "x", name: "Nobody", metatype: "human", attributes: razor.attributes });
const view: CharacterView = { kind: "pc", id: "razor", name: "Razor", monitor: { physicalBoxes: 11, stunBoxes: 10, overflowBoxes: 12, physical: 4, stun: 0, overflow: 0 }, status: "active", woundModifier: 1 };
const edge: EdgeView = { id: "razor", points: 2, rank: 3, spentThisRound: false };

const open = (over: Partial<Parameters<typeof SheetDialog>[0]> = {}) => {
  const props = { sheet: razor, view, edge, onClose: vi.fn(), ...over };
  render(
    <div>
      <button>Behind</button>
      <SheetDialog {...props} />
    </div>,
  );
  return props;
};
const tab = (name: string) => screen.getByRole("tab", { name });
const panel = () => screen.getByRole("tabpanel");
const valueOf = (term: string) => within(panel()).getAllByRole("term").find((t) => t.textContent?.startsWith(term))?.nextElementSibling?.textContent;
const stat = (name: string) => within(within(panel()).getByRole("table", { name: "Attributes" })).getByText(name, { selector: ".tip" }).closest("tr")!;
const rows = (table: string) => within(within(panel()).getByRole("table", { name: table })).getAllByRole("row").slice(1).map((r) => r.textContent);

describe("a character's sheet", () => {
  it("is a modal dialog named for the character, starting on the selected tab, with the page behind inert", () => {
    open();
    const dialog = screen.getByRole("dialog", { name: "Razor" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(tab("Overview"));
    expect(tab("Overview").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Behind").hasAttribute("inert")).toBe(true);
  });

  it("says who they are, who plays them, their Karma and the Edge they have now", () => {
    open();
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("ork · played by Sam · Karma 6 (24 total)");
    expect(dialog.textContent).toContain("Edge 2/3");
    expect(within(dialog).getAllByRole("tooltip", { hidden: true }).map((t) => t.textContent)).toContain("2 Edge points on hand; Edge rank 3, which a session starts with.");
  });

  it("has a tab for each part of the sheet, and none for a part with nothing in it", () => {
    open();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Overview", "Combat", "Gear", "Magic & Matrix", "Contacts & Life", "Story"]);
  });

  it("shows only the overview for a sheet with nothing but attributes", () => {
    open({ sheet: minimal });
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Overview"]);
    expect(panel().textContent).toContain("No skills on this sheet.");
  });

  it("moves between tabs with the arrow keys, Home and End, going round at the ends", async () => {
    const onTab = vi.fn();
    open({ onTab });
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(tab("Combat"));
    expect(tab("Combat").getAttribute("aria-selected")).toBe("true");
    expect(onTab).toHaveBeenLastCalledWith("combat");
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toBe(tab("Story"));
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(tab("Overview"));
    await userEvent.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(tab("Story"));
    await userEvent.keyboard("{Home}");
    expect(document.activeElement).toBe(tab("Overview"));
  });

  it("only the selected tab is a tab stop, and its panel is labelled by it", () => {
    open();
    expect(tab("Overview").getAttribute("tabindex")).toBe("0");
    expect(tab("Combat").getAttribute("tabindex")).toBe("-1");
    expect(panel().getAttribute("aria-labelledby")).toBe(tab("Overview").id);
  });

  it("opens on the tab it was last left on, or the overview when this sheet has no such tab", () => {
    open({ initialTab: "story" });
    expect(tab("Story").getAttribute("aria-selected")).toBe("true");
  });

  it("opens on the overview when the remembered tab is missing from this sheet", () => {
    open({ sheet: minimal, initialTab: "story" });
    expect(tab("Overview").getAttribute("aria-selected")).toBe("true");
  });

  it("closes on Escape, on the close button and on a click outside, but not on a click inside", async () => {
    const props = open();
    await userEvent.click(panel());
    expect(props.onClose).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    expect(props.onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Close Razor's sheet" }));
    expect(props.onClose).toHaveBeenCalledTimes(2);
    await userEvent.click(screen.getByRole("dialog"));
    expect(props.onClose).toHaveBeenCalledTimes(3);
  });

  it("lets Escape close an open tooltip first, without closing the sheet", async () => {
    const props = open();
    (stat("Defense rating").querySelector(".tip") as HTMLElement).focus();
    await userEvent.keyboard("{Escape}");
    expect(props.onClose).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
});

describe("the overview", () => {
  it("shows every attribute, and Magic only because it is above 0", () => {
    open();
    expect(["BOD", "AGI", "REA", "STR", "WIL", "LOG", "INT", "CHA"].map(valueOf)).toEqual(["6", "5", "4", "5", "3", "2", "4", "2"]);
    expect(valueOf("Edge")).toBe("3");
    expect(valueOf("Essence")).toBe("5.8");
    expect(valueOf("Magic")).toBe("3");
    expect(valueOf("Resonance")).toBeUndefined();
  });

  it("works out what the attributes come to, the fight numbers first and a line before the attribute-only tests", () => {
    open();
    const value = (name: string) => stat(name).lastElementChild?.textContent;
    expect(["Initiative", "Defense rating", "Unarmed attack", "Composure", "Judge Intentions", "Memory", "Lift/Carry"].map(value)).toEqual(["8 + 2D6", "18", "9", "5", "7", "6", "9"]);
    expect(stat("Composure").className).toContain("sep");
    expect(panel().textContent).not.toContain("Attribute-only tests");
  });

  it("says in each number's tooltip what it is for and how it is worked out", () => {
    open();
    const tip = stat("Defense rating").querySelector("[role=tooltip]")!.textContent!;
    expect(tip).toContain("Body 6 + Armor jacket 12");
    expect(stat("Composure").querySelector("[role=tooltip]")!.textContent).toContain("Willpower 3 + Charisma 2");
  });

  it("rules a line under Edge, Essence and Magic, as between the fight numbers and the attribute-only tests", () => {
    open();
    expect(within(panel()).getAllByRole("term").find((t) => t.textContent === "Essence")!.closest("dl")!.className).toContain("ruled");
  });

  it("puts the sections in order: attributes and condition, skills beside the numbers, what is ready, then knowledge and languages", () => {
    open();
    expect(within(panel()).getAllByRole("heading").map((h) => h.textContent)).toEqual(["Attributes", "Condition", "Skills", "Attributes", "Ready", "Knowledge & languages"]);
  });

  it("shows how hurt they are now, and what their wounds cost", () => {
    open();
    expect(within(panel()).getByRole("img", { name: "Physical 4 of 11" })).toBeTruthy();
    expect(panel().textContent).toContain("−1 die from wounds");
  });

  it("lists the skills by rank with each specialization under its skill, then knowledge and languages", () => {
    open();
    expect(rows("Skills")).toEqual(["Firearms6", "Pistols +2", "Close Combat5", "Athletics4", "Perception3", "Stealth2"]);
    expect(panel().textContent).toContain("Seattle gangs 3 · Or'zet 2 (language)");
  });

  it("marks an expertise as +3", () => {
    open({ sheet: { ...razor, specializations: [{ skill: "firearms", name: "Pistols", expertise: true }] } });
    expect(rows("Skills")).toContain("Pistols +3 expertise");
  });

  it("shows what they have ready: the primary weapons and armor", () => {
    open();
    expect(rows("Ready")).toEqual(["Ares Predator VI8P · SA · AR 10/9/6/3 · 15(c)", "Combat axe7P · AR 9", "Armor jacketArmor 12"]);
  });
});

describe("the combat tab", () => {
  it("lists ranged weapons with their damage, mode, attack rating at each range and ammo, and marks what is ready", async () => {
    open({ initialTab: "combat" });
    expect(rows("Ranged weapons")).toEqual([
      "Ares Predator VIREADY8PPhysicalSA1096315(c)",
      "Defiance EX Shocker7SStunSS86–out of range–out of range4(m)",
    ]);
  });

  it("lists melee weapons and unarmed, and the armor with what Defense Rating comes to", () => {
    open({ initialTab: "combat" });
    expect(rows("Melee weapons")).toEqual(["Combat axeREADY7PPhysical9", "Unarmed9"]);
    expect(rows("Armor")).toEqual(["Armor jacketREADY12", "Helmet1Adds to the jacket"]);
    expect(panel().textContent).toContain("Defense rating 18 = Body 6 + Armor jacket 12");
  });
});

describe("the gear tab", () => {
  it("lists augmentations with the Essence they cost, gear, vehicles and qualities", () => {
    open({ initialTab: "gear" });
    expect(rows("Augmentations")).toEqual(["Cybereyes20.2Low-light, flare compensation"]);
    expect(panel().textContent).toContain("Essence 5.8 (0.2 spent on augmentations)");
    expect(rows("Gear")).toEqual(["Commlink3", "Medkit3Half used"]);
    expect(rows("Vehicles")).toEqual(["Americar4/4620140106124"]);
    expect(within(panel()).getByRole("list", { name: "Qualities" }).textContent).toContain("Distinctive Style");
  });

  it("shows gear and qualities written as text as they were written", () => {
    open({ sheet: { ...razor, gear: "Rope\nTorch", qualities: "Lucky" }, initialTab: "gear" });
    expect(within(panel()).getByText(/Rope\s+Torch/).className).toContain("text");
    expect(within(panel()).getByText("Lucky")).toBeTruthy();
  });
});

describe("the magic & matrix tab", () => {
  it("shows adept powers and the Matrix, and leaves out spells when there are none", () => {
    open({ initialTab: "magic" });
    expect(panel().textContent).toContain("Killing Hands");
    expect(valueOf("Firewall")).toBe("3");
    expect(valueOf("Programs")).toBe("Encryption");
    expect(valueOf("Devices")).toBe("Commlink (3)");
    expect(within(panel()).queryByRole("table", { name: "Spells & complex forms" })).toBeNull();
  });
});

describe("the contacts & life tab", () => {
  it("shows each contact with their connection and loyalty, and the character's life", () => {
    open({ initialTab: "life" });
    const contact = within(panel()).getByRole("listitem");
    expect(contact.textContent).toContain("Mama Rose");
    expect(contact.textContent).toContain("CONN 2");
    expect(contact.textContent).toContain("LOY 3");
    expect(valueOf("Personal")).toBe("Salish · 29 · male · 2.0 m · 110 kg · Scar over the left eye");
    expect(valueOf("Standing")).toBe("Karma 6 (24 total) · Reputation 2 · Heat 1");
    expect(valueOf("Lifestyle")).toBe("Low · ¥2,300");
    expect(valueOf("Fake IDs")).toBe("Rating 3 SIN: Dale Hart");
  });
});

describe("the story tab", () => {
  it("shows the backstory, the runs newest first, and the notes", () => {
    const history = [...razor.history!, { run: 2, date: "2081-04-01", summary: "Pulled a data heist." }];
    open({ sheet: { ...razor, history }, initialTab: "story" });
    expect(panel().textContent).toContain("Raised in Tacoma");
    const runs = within(within(panel()).getByRole("list", { name: "Runs" })).getAllByRole("listitem").map((li) => li.textContent);
    expect(runs[0]).toContain("Pulled a data heist.");
    expect(runs[1]).toContain("Run 1 · 2081-03-14 · night-one");
    expect(runs[1]).toContain("With: Doc");
    expect(panel().textContent).toContain("Example character used by the tests and the docs.");
  });
});
