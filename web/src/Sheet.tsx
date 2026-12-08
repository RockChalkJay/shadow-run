import { SKILL_NAMES, sheetStats, type CharacterSheet, type CharacterView, type EdgeView, type Skill } from "@shadow-run/shared";
import { useId, useRef, useState } from "react";
import { useModal } from "./modal";
import { edgeHelp, Tip, Tracks } from "./Rail";

export type SheetTab = "overview" | "combat" | "gear" | "magic" | "life" | "story";

type Sheet = CharacterSheet;
type Damage = NonNullable<Sheet["rangedWeapons"]>[number]["damage"];
type Ranges = NonNullable<NonNullable<Sheet["rangedWeapons"]>[number]["ranges"]>;

const some = (x: string | readonly unknown[] | undefined) => (typeof x === "string" ? x.trim() !== "" : (x?.length ?? 0) > 0);
const anyValue = (o: object | undefined) => o !== undefined && Object.values(o).some((v) => (Array.isArray(v) || typeof v === "string" ? some(v) : v !== undefined));
const joined = (parts: Array<string | number | false | undefined>) => parts.filter((p) => p !== undefined && p !== false && p !== "").join(" · ");
const money = (n: number) => `¥${n.toLocaleString("en-US")}`;
const karmaLine = (s: Sheet) => s.personal?.karma === undefined ? undefined : `Karma ${s.personal.karma}${s.personal.totalKarma !== undefined ? ` (${s.personal.totalKarma} total)` : ""}`;

/** The tabs in order. A tab is left out when the sheet has nothing for it, except the overview. */
const TABS: Array<{ id: SheetTab; label: string; has: (s: Sheet) => boolean; Panel: (p: { sheet: Sheet; view: CharacterView | undefined }) => React.ReactNode }> = [
  { id: "overview", label: "Overview", has: () => true, Panel: Overview },
  { id: "combat", label: "Combat", has: (s) => some(s.rangedWeapons) || some(s.meleeWeapons) || some(s.armor), Panel: Combat },
  { id: "gear", label: "Gear", has: (s) => some(s.augmentations) || some(s.gear) || some(s.vehicles) || some(s.qualities), Panel: Gear },
  { id: "magic", label: "Magic & Matrix", has: (s) => some(s.spells) || some(s.abilities) || anyValue(s.matrix), Panel: MagicMatrix },
  { id: "life", label: "Contacts & Life", has: (s) => some(s.contacts) || anyValue(s.personal) || anyValue(s.lifestyle), Panel: Life },
  { id: "story", label: "Story", has: (s) => some(s.backstory) || some(s.history) || some(s.notes), Panel: Story },
];

/**
 * A player character's whole sheet, read-only, over the table. Edge and condition come from the table, so they move while it is open.
 * The tabs follow the ARIA tabs pattern: arrow keys, Home and End move between them, and only the selected one is a tab stop.
 */
export function SheetDialog({ sheet, view, edge, initialTab = "overview", onTab, onClose }: {
  sheet: Sheet;
  view: CharacterView | undefined;
  edge: EdgeView | undefined;
  initialTab?: SheetTab;
  onTab?: (tab: SheetTab) => void;
  onClose: () => void;
}) {
  const tabs = TABS.filter((t) => t.has(sheet));
  const [chosen, setChosen] = useState(initialTab);
  const current = tabs.find((t) => t.id === chosen) ?? tabs[0]!;
  const root = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLButtonElement | null>(null);
  // A fight starting while the sheet is open replaces the side panel's cards, and with them the button that opened it.
  const onKeyDown = useModal(root, selected, onClose, () => [...document.querySelectorAll<HTMLElement>("[data-sheet]")].find((b) => b.dataset.sheet === sheet.id) ?? null);
  const id = useId();
  const tabId = (t: SheetTab) => `${id}-tab-${t}`;

  const choose = (t: SheetTab) => {
    setChosen(t);
    onTab?.(t);
    document.getElementById(tabId(t))?.focus();
  };
  const onTabKey = (e: React.KeyboardEvent) => {
    const i = tabs.indexOf(current);
    const to = { ArrowRight: tabs[(i + 1) % tabs.length], ArrowLeft: tabs[(i - 1 + tabs.length) % tabs.length], Home: tabs[0], End: tabs.at(-1) }[e.key];
    if (!to) return;
    e.preventDefault();
    choose(to.id);
  };

  return (
    <div className="modal" ref={root} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} onKeyDown={onKeyDown} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="card sheet">
        <header className="sheet-head">
          <div>
            <h2 id={`${id}-title`}>{sheet.name}</h2>
            <p className="dim">{joined([sheet.metatype, sheet.player && `played by ${sheet.player}`, karmaLine(sheet)])}</p>
          </div>
          <Tip className="tag edge" text={edge ? edgeHelp(edge) : `Edge rank ${sheet.attributes.edge}, which a session starts with.`}>
            Edge {edge ? `${edge.points}/${edge.rank}` : sheet.attributes.edge}
          </Tip>
          <button className="close" aria-label={`Close ${sheet.name}'s sheet`} onClick={onClose}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </header>
        <div className="tabs" role="tablist" aria-label={`${sheet.name}'s sheet`} onKeyDown={onTabKey}>
          {tabs.map((t) => (
            <button
              key={t.id}
              id={tabId(t.id)}
              ref={t === current ? selected : undefined}
              role="tab"
              aria-selected={t === current}
              aria-controls={`${id}-panel`}
              tabIndex={t === current ? 0 : -1}
              onClick={() => choose(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="sheet-body" id={`${id}-panel`} role="tabpanel" aria-labelledby={tabId(current.id)} tabIndex={0}>
          <current.Panel sheet={sheet} view={view} />
        </div>
      </div>
    </div>
  );
}

// ---- pieces ----------------------------------------------------------------------------------

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="sheet-sec">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

interface Col { head: string; num?: boolean }

/** A table. A wide one's cells carry their column's name, so a narrow window can show each of its rows as a card. */
function Table({ label, cols, rows }: { label: string; cols: Col[]; rows: Array<{ key: string; cells: React.ReactNode[]; className?: string }> }) {
  return (
    <table className={cols.length > 3 ? "sheet-table stack" : "sheet-table"} aria-label={label}>
      <thead><tr>{cols.map((c) => <th key={c.head} scope="col" className={c.num ? "fig" : undefined}>{c.head}</th>)}</tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className={r.className}>
            {r.cells.map((cell, i) => <td key={i} data-label={cols[i]?.head} className={cols[i]?.num ? "fig" : undefined}>{cell}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A notes column, only when some row has notes. */
const withNotes = <T extends { notes?: string | undefined }>(items: readonly T[], cols: Col[], cells: (item: T) => React.ReactNode[]) => {
  const notes = items.some((i) => some(i.notes));
  return { cols: notes ? [...cols, { head: "Notes" }] : cols, cells: (item: T) => (notes ? [...cells(item), item.notes ?? ""] : cells(item)) };
};

/** Labelled values: in a row that wraps, or with `rows`, one to a line; `ruled` draws a line under them. */
function Pairs({ items, rows = false, ruled = false }: { items: Array<[React.ReactNode, React.ReactNode] | false | undefined>; rows?: boolean; ruled?: boolean }) {
  return (
    <dl className={["pairs", rows && "rows", ruled && "ruled"].filter(Boolean).join(" ")}>
      {items.filter((i): i is [React.ReactNode, React.ReactNode] => !!i).map(([term, value], n) => (
        <div key={n}><dt>{term}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

const dv = (d: Damage) => `${d.value}${d.type === "physical" ? "P" : "S"}`;

function DamageChip({ damage }: { damage: Damage }) {
  return <Tip focusable={false} className={`dv ${damage.type}`} text={damage.type === "physical" ? "Physical" : "Stun"}>{dv(damage)}</Tip>;
}

function Ready() {
  return <span className="tag ready">READY</span>;
}

const RANGES = ["close", "near", "far", "extreme"] as const;

function Range({ value }: { value: number | undefined }) {
  return value === undefined ? <><span aria-hidden="true">–</span><span className="sr-only">out of range</span></> : <>{value}</>;
}

const ratings = (ranges: Ranges | undefined) => RANGES.map((r) => ranges?.[r] ?? "–").join("/");

// ---- the tabs --------------------------------------------------------------------------------

const ATTRIBUTES = [
  ["body", "BOD", "Body"], ["agility", "AGI", "Agility"], ["reaction", "REA", "Reaction"], ["strength", "STR", "Strength"],
  ["willpower", "WIL", "Willpower"], ["logic", "LOG", "Logic"], ["intuition", "INT", "Intuition"], ["charisma", "CHA", "Charisma"],
] as const;

const dice = (n: number) => `${n} ${n === 1 ? "die" : "dice"}`;

function Overview({ sheet, view }: { sheet: Sheet; view: CharacterView | undefined }) {
  const a = sheet.attributes;
  const stats = sheetStats(sheet);
  const armor = sheet.armor?.find((p) => p.primary);
  const ready = [
    ...(sheet.rangedWeapons ?? []).filter((w) => w.primary).map((w) => ({ key: `r-${w.name}`, cells: [w.name, joined([dv(w.damage), w.mode, `AR ${ratings(w.ranges)}`, w.ammo])] })),
    ...(sheet.meleeWeapons ?? []).filter((w) => w.primary).map((w) => ({ key: `m-${w.name}`, cells: [w.name, joined([dv(w.damage), w.close !== undefined && `AR ${w.close}`])] })),
    ...(armor ? [{ key: `a-${armor.name}`, cells: [armor.name, `Armor ${armor.rating}`] }] : []),
  ];
  return (
    <>
      <div className="sheet-top">
        <Section title="Attributes">
          <dl className="attrs">
            {ATTRIBUTES.map(([key, short, long]) => (
              <div key={key}><dt><Tip focusable={false} text={long}>{short}</Tip></dt><dd>{a[key]}</dd></div>
            ))}
          </dl>
          <Pairs ruled items={[["Edge", a.edge], ["Essence", a.essence], a.magic > 0 && ["Magic", a.magic], a.resonance > 0 && ["Resonance", a.resonance]]} />
        </Section>
        {view && (
          <Section title="Condition">
            <Tracks character={view} />
            {view.woundModifier > 0 && <p className="tag warn">−{dice(view.woundModifier)} from wounds</p>}
          </Section>
        )}
      </div>
      <div className="sheet-cols">
        <Section title="Skills">
          <Skills sheet={sheet} />
        </Section>
        <Section title="Attributes">
          <Table label="Attributes" cols={[{ head: "Stat" }, { head: "Value", num: true }]} rows={[
            { key: "fight", className: "group", cells: ["In a fight", ""] },
            stat("Initiative", "The order people act in a fight.", `Reaction ${a.reaction} + Intuition ${a.intuition}, then roll ${stats.initiative.dice}D6 and add them`, `${stats.initiative.base} + ${stats.initiative.dice}D6`),
            stat("Defense rating", "Set against an attacker's Attack Rating: the side 4 or more ahead gains Edge.", armor ? `Body ${a.body} + ${armor.name} ${armor.rating}` : `Body ${a.body}; no armor is marked primary`, stats.defenseRating),
            stat("Unarmed attack", "Attack Rating for punches and kicks, at close range.", `Reaction ${a.reaction} + Strength ${a.strength}`, stats.unarmedAttackRating),
            { ...stat("Composure", "Dice to resist fear, intimidation and shock.", `Willpower ${a.willpower} + Charisma ${a.charisma}`, stats.composure), className: "sep" },
            stat("Judge Intentions", "Dice to read what someone means, or whether they are lying.", `Willpower ${a.willpower} + Intuition ${a.intuition}`, stats.judgeIntentions),
            stat("Memory", "Dice to remember something.", `Logic ${a.logic} + Intuition ${a.intuition}`, stats.memory),
            stat("Lift/Carry", "Dice to lift or carry something heavy.", `Body ${a.body} + Willpower ${a.willpower}`, stats.liftCarry),
          ]} />
        </Section>
      </div>
      {ready.length > 0 && (
        <Section title="Ready">
          <Table label="Ready" cols={[{ head: "Item" }, { head: "Stats" }]} rows={ready} />
        </Section>
      )}
      {some(sheet.knowledge) && (
        <Section title="Knowledge & languages">
          <p>{sheet.knowledge!.map((k) => `${k.name} ${k.rating}${k.type === "language" ? " (language)" : ""}`).join(" · ")}</p>
        </Section>
      )}
    </>
  );
}

/** A row of the table of what the attributes come to; its tooltip says what the number is for, then how it is worked out. */
const stat = (name: string, use: string, formula: string, value: React.ReactNode) => ({
  key: name,
  cells: [<Tip text={`${use}\n${formula}`}>{name}</Tip>, value],
});

function Skills({ sheet }: { sheet: Sheet }) {
  const ranked = new Map<Skill, number>(Object.entries(sheet.skills) as Array<[Skill, number]>);
  for (const s of sheet.specializations) if (!ranked.has(s.skill)) ranked.set(s.skill, 0);
  if (ranked.size === 0) return <p className="dim">No skills on this sheet.</p>;
  const order = [...ranked].sort(([a, ra], [b, rb]) => rb - ra || SKILL_NAMES[a].localeCompare(SKILL_NAMES[b]));
  const rows = order.flatMap(([skill, rank]) => [
    { key: skill, cells: [SKILL_NAMES[skill], rank > 0 ? rank : "–"] },
    ...sheet.specializations.filter((s) => s.skill === skill).map((s) => ({ key: `${skill}-${s.name}`, className: "spec", cells: [`${s.name} ${s.expertise ? "+3 expertise" : "+2"}`, ""] })),
  ]);
  return <Table label="Skills" cols={[{ head: "Skill" }, { head: "Rank", num: true }]} rows={rows} />;
}

function Combat({ sheet }: { sheet: Sheet }) {
  const a = sheet.attributes;
  const stats = sheetStats(sheet);
  const ranged = sheet.rangedWeapons ?? [];
  const melee = sheet.meleeWeapons ?? [];
  const armor = sheet.armor ?? [];
  const primary = armor.find((p) => p.primary);
  const r = withNotes(ranged, [{ head: "Weapon" }, { head: "DV" }, { head: "Mode" }, { head: "Close", num: true }, { head: "Near", num: true }, { head: "Far", num: true }, { head: "Extreme", num: true }, { head: "Ammo" }],
    (w) => [<>{w.name}{w.primary && <Ready />}</>, <DamageChip damage={w.damage} />, w.mode ?? "", ...RANGES.map((k) => <Range value={w.ranges?.[k]} />), w.ammo ?? ""]);
  const m = withNotes(melee, [{ head: "Weapon" }, { head: "DV" }, { head: "AR (close)", num: true }], (w) => [<>{w.name}{w.primary && <Ready />}</>, <DamageChip damage={w.damage} />, w.close ?? ""]);
  const ar = withNotes(armor, [{ head: "Armor" }, { head: "Rating", num: true }], (p) => [<>{p.name}{p.primary && <Ready />}</>, p.rating]);
  return (
    <>
      {ranged.length > 0 && (
        <Section title="Ranged weapons">
          <Table label="Ranged weapons" cols={r.cols} rows={ranged.map((w, i) => ({ key: `${i}`, cells: r.cells(w) }))} />
        </Section>
      )}
      <Section title="Melee weapons">
        <Table label="Melee weapons" cols={m.cols} rows={[
          ...melee.map((w, i) => ({ key: `${i}`, cells: m.cells(w) })),
          { key: "unarmed", cells: ["Unarmed", "", stats.unarmedAttackRating, ...(m.cols.length > 3 ? [""] : [])] },
        ]} />
      </Section>
      {armor.length > 0 && (
        <Section title="Armor">
          <Table label="Armor" cols={ar.cols} rows={armor.map((p, i) => ({ key: `${i}`, cells: ar.cells(p) }))} />
        </Section>
      )}
      <p className="dim">Defense rating {stats.defenseRating} = Body {a.body}{primary ? ` + ${primary.name} ${primary.rating}` : ""}</p>
    </>
  );
}

const VEHICLE_STATS = [
  ["handling", "Handling"], ["acceleration", "Accel"], ["speedInterval", "Speed int."], ["topSpeed", "Top speed"], ["body", "Body"],
  ["armor", "Armor"], ["pilot", "Pilot"], ["sensor", "Sensor"], ["seats", "Seats"],
] as const;

function Gear({ sheet }: { sheet: Sheet }) {
  const augs = sheet.augmentations ?? [];
  const spent = Number(augs.reduce((sum, x) => sum + (x.essence ?? 0), 0).toFixed(2));
  const aug = withNotes(augs, [{ head: "Augmentation" }, { head: "Rating", num: true }, { head: "Essence", num: true }], (x) => [x.name, x.rating ?? "", x.essence ?? ""]);
  const vehicles = sheet.vehicles ?? [];
  const veh = withNotes(vehicles, [{ head: "Vehicle" }, ...VEHICLE_STATS.map(([, head]) => ({ head }))], (v) => [v.name, ...VEHICLE_STATS.map(([k]) => v[k] ?? "")]);
  return (
    <>
      {augs.length > 0 && (
        <Section title="Augmentations">
          <Table label="Augmentations" cols={aug.cols} rows={augs.map((x, i) => ({ key: `${i}`, cells: aug.cells(x) }))} />
          {spent > 0 && <p className="dim">Essence {sheet.attributes.essence} ({spent} spent on augmentations)</p>}
        </Section>
      )}
      {some(sheet.gear) && (
        <Section title="Gear">
          {typeof sheet.gear === "string" ? <p className="text">{sheet.gear}</p> : <GearTable items={sheet.gear} />}
        </Section>
      )}
      {vehicles.length > 0 && (
        <Section title="Vehicles">
          <Table label="Vehicles" cols={veh.cols} rows={vehicles.map((v, i) => ({ key: `${i}`, cells: veh.cells(v) }))} />
        </Section>
      )}
      {some(sheet.qualities) && (
        <Section title="Qualities">
          {typeof sheet.qualities === "string" ? <p className="text">{sheet.qualities}</p> : (
            <ul className="quals" aria-label="Qualities">
              {sheet.qualities.map((q, i) => (
                <li key={i}>
                  {q.type && <Tip focusable={false} className={`sign ${q.type}`} text={q.type === "positive" ? "Positive quality" : "Negative quality"}>{q.type === "positive" ? "+" : "−"}</Tip>}
                  <span>{q.name}</span>
                  {q.rating !== undefined && <span className="fig">{q.rating}</span>}
                  {q.notes && <span className="dim">{q.notes}</span>}
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}
    </>
  );
}

function GearTable({ items }: { items: Exclude<Sheet["gear"], string> }) {
  const g = withNotes(items, [{ head: "Item" }, { head: "Rating", num: true }], (x) => [x.name, x.rating ?? ""]);
  return <Table label="Gear" cols={g.cols} rows={items.map((x, i) => ({ key: `${i}`, cells: g.cells(x) }))} />;
}

const SPELL_KIND = { spell: "Spell", preparation: "Preparation", ritual: "Ritual", complexForm: "Complex form" } as const;

function MagicMatrix({ sheet }: { sheet: Sheet }) {
  const spells = sheet.spells ?? [];
  const abilities = sheet.abilities ?? [];
  const mx = sheet.matrix;
  const ab = withNotes(abilities, [{ head: "Power" }, { head: "Level", num: true }], (p) => [p.name, p.level ?? ""]);
  return (
    <>
      {spells.length > 0 && (
        <Section title="Spells & complex forms">
          <Table
            label="Spells & complex forms"
            cols={[{ head: "Name" }, { head: "Kind" }, { head: "Type/target" }, { head: "Range" }, { head: "Duration" }, { head: "Drain" }]}
            rows={spells.map((s, i) => ({ key: `${i}`, cells: [s.name, SPELL_KIND[s.kind], s.typeTarget ?? "", s.range ?? "", s.duration ?? "", s.drain ?? ""] }))}
          />
        </Section>
      )}
      {abilities.length > 0 && (
        <Section title="Adept powers">
          <Table label="Adept powers" cols={ab.cols} rows={abilities.map((p, i) => ({ key: `${i}`, cells: ab.cells(p) }))} />
        </Section>
      )}
      {mx && anyValue(mx) && (
        <Section title="Matrix">
          <Pairs items={[
            mx.attack !== undefined && ["Attack", mx.attack],
            mx.sleaze !== undefined && ["Sleaze", mx.sleaze],
            mx.dataProcessing !== undefined && ["Data Processing", mx.dataProcessing],
            mx.firewall !== undefined && ["Firewall", mx.firewall],
          ]} />
          <Pairs rows items={[
            some(mx.devices) && ["Devices", mx.devices!.map((d) => (d.rating !== undefined ? `${d.name} (${d.rating})` : d.name)).join(", ")],
            some(mx.programs) && ["Programs", mx.programs!.join(", ")],
          ]} />
        </Section>
      )}
    </>
  );
}

function Life({ sheet }: { sheet: Sheet }) {
  const p = sheet.personal;
  const l = sheet.lifestyle;
  const standing = joined([karmaLine(sheet), p?.reputation !== undefined && `Reputation ${p.reputation}`, p?.heat !== undefined && `Heat ${p.heat}`]);
  const personal = joined([p?.ethnicity, p?.age, p?.sex, p?.height, p?.weight, p?.misc]);
  const lifestyle = joined([l?.primary, l?.nuyen !== undefined && money(l.nuyen)]);
  return (
    <>
      {some(sheet.contacts) && (
        <Section title="Contacts">
          <ul className="contacts" aria-label="Contacts">
            {sheet.contacts!.map((c, i) => (
              <li key={i}>
                <div className="contact-head">
                  <b>{c.name}</b>
                  <span className="fig">
                    <Tip focusable={false} text="Connection: how much they can do">CONN {c.connection}</Tip> · <Tip focusable={false} text="Loyalty: how much they will do for you">LOY {c.loyalty}</Tip>
                  </span>
                </div>
                {c.notes && <p className="dim">{c.notes}</p>}
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Pairs rows items={[
        personal !== "" && ["Personal", personal],
        standing !== "" && ["Standing", standing],
        lifestyle !== "" && ["Lifestyle", lifestyle],
        some(l?.licenses) && ["Licenses", l!.licenses],
        some(l?.fakeIds) && ["Fake IDs", l!.fakeIds!.join(", ")],
      ]} />
    </>
  );
}

function Story({ sheet }: { sheet: Sheet }) {
  const runs = [...(sheet.history ?? [])].sort((a, b) => b.run - a.run);
  return (
    <>
      {some(sheet.backstory) && <Section title="Backstory"><p className="text">{sheet.backstory}</p></Section>}
      {runs.length > 0 && (
        <Section title="Runs">
          <p className="dim small">Newest first</p>
          <ol className="runs" aria-label="Runs">
            {runs.map((r) => (
              <li key={r.run}>
                <p className="run-head">{joined([`Run ${r.run}`, r.date, r.campaign])}</p>
                <p>{r.summary}</p>
                {(r.goal || some(r.with)) && <p className="dim">{joined([r.goal && `Goal: ${r.goal}`, some(r.with) && `With: ${r.with!.join(", ")}`])}</p>}
                {r.consequences && <p className="dim">Outcome: {r.consequences}</p>}
              </li>
            ))}
          </ol>
        </Section>
      )}
      {some(sheet.notes) && <Section title="Notes"><p className="text">{sheet.notes}</p></Section>}
    </>
  );
}
