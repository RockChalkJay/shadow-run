// Plays two short sessions with the real `claude` CLI as the GM, with a save between them, and checks that the campaign is remembered:
// a character met in the first session comes back in the second, the notes and the log were written, a save leaves the table alone, and
// nothing you wrote in your own notes was lost. It spends a good part of your Claude plan's usage (about nine turns), so run it once, not often.
//
//   npm run check:continuity
//   SHADOWRUN_GM_MODEL=haiku npm run check:continuity      to try another model
//   SHADOWRUN_GM_EFFORT=medium npm run check:continuity    to try another effort (low by default, to spend less)
//
// It works in a folder of its own in the system's temporary files, never in `campaigns/`.

import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultLoreDir, parseEffort } from "../src/config.js";
import { createReference } from "../src/reference/index.js";
import { MEMORY_FILES, parseNpcs, parseSessions, parseThreads } from "../src/game/campaignMemory.js";
import { demoParty } from "../src/game/demoParty.js";
import { GameSession } from "../src/game/session.js";
import { CampaignStore } from "../src/game/store.js";
import { ClaudeGmDriver } from "../src/gm/claudeDriver.js";
import type { GmDriver } from "../src/gm/driver.js";

const model = process.env.SHADOWRUN_GM_MODEL ?? "sonnet";
const effort = parseEffort(process.env.SHADOWRUN_GM_EFFORT) ?? "low";
const checks: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, detail });
const note = (text: string) => console.log(`  ${text}`);

let cost = 0;
let usage = "unknown";
const toolCalls: string[] = [];

/** Watches the driver's events for cost, usage and which tools the GM used, without changing anything. */
const tap = (inner: GmDriver): GmDriver => ({
  takeTurn: (input, ctx) =>
    inner.takeTurn(input, {
      ...ctx,
      onEvent: (event) => {
        if (event.type === "done") cost += event.costUsd;
        if (event.type === "rate_limit") usage = `${Math.round(event.fiveHourUtilization * 100)}%`;
        if (event.type === "tool_use") toolCalls.push(event.name.split("__").at(-1)!);
        ctx.onEvent(event);
      },
    }),
  refreshParty: (party) => inner.refreshParty?.(party) ?? Promise.resolve(),
  close: () => inner.close?.() ?? Promise.resolve(),
});

// What a table keeps by hand, in the formats the game reads. The lines marked HAND are the owner's own words: the game must never lose them.
// The NPC table is the one part the game rewrites (it adds a Stats column, and the GM may update a row), so for it the check is that the owner's note is kept.
const BIBLE = `# Campaign Bible

Seattle, 2081. Rain, neon and corporate knives. HAND: keep the tone dry and gritty.

## Standing Plot Threads

1. **The Train Fallout** — active, just starting. A corp has noticed the team.

## Factions

- Renraku: sleek and dangerous. HAND: never show their face in the first scene.
`;
const NPCS = `# NPC Tracker

Status legend: **Alive / Dead / Burned / Ally / Enemy / Unknown**

| Name | Role/Affiliation | Status | Notes |
| :--- | :--- | :--- | :--- |
| Mama Rose | Runs the noodle stand | Ally | HAND: knows everyone's order |

HAND: stat blocks go below, by Professional Rating.
`;
const LOG = `# Session Log

Append-only. HAND: newest session at the bottom.

---

## Prior History (reconstructed, pre-log)

- **"Ghost Train"** — completed before this log began. HAND: payout 50,000 nuyen each.

---
`;
const HAND = ["HAND: keep the tone dry and gritty.", "HAND: never show their face in the first scene.", "HAND: stat blocks go below, by Professional Rating.", "Append-only. HAND: newest session at the bottom.", '**"Ghost Train"** — completed before this log began. HAND: payout 50,000 nuyen each.'];

async function open(store: CampaignStore) {
  const real = await ClaudeGmDriver.start({ party: demoParty, model, effort, ...(process.env.CLAUDE_BIN && { claudeBin: process.env.CLAUDE_BIN }) });
  const session = await GameSession.create({ reference: createReference({ loreDir: defaultLoreDir(), referenceDir: await mkdtemp(join(tmpdir(), "shadow-run-check-reference-")) }), store, party: demoParty, driver: tap(real), emit: () => {} });
  return { session, close: async () => (await session.close(), await real.close()) };
}

const gmSince = async (store: CampaignStore, after: number) =>
  (await store.recentEntries(500))
    .filter((e) => e.id > after && e.kind === "gm")
    .map((e) => (e as { text: string }).text)
    .join("\n\n");
const lastId = async (store: CampaignStore) => (await store.recentEntries(1)).at(-1)?.id ?? 0;

async function turn(label: string, store: CampaignStore, session: GameSession, act: () => Promise<unknown>) {
  const before = await lastId(store);
  console.log(`\n=== ${label} ===`);
  await act();
  await session.whenIdle();
  const said = await gmSince(store, before);
  console.log(said ? said.replace(/^/gm, "  GM: ") : "  (the GM said nothing)");
  const status = session.snapshot().gm;
  if (status.phase === "error") note(`[error] ${status.message}`);
  return said;
}

/** The GM takes no turn while a roll is waiting: skip what can be skipped, fail what cannot. */
async function clearRolls(store: CampaignStore, session: GameSession) {
  for (let round = 0; round < 4; round++) {
    const waiting = session.snapshot().pendingRolls;
    if (waiting.length === 0) return;
    await turn(`clearing ${waiting.length} roll(s)`, store, session, async () => {
      for (const r of waiting) {
        if (r.soak || r.attack?.role === "defender") await session.submitRoll(r.id, { mode: "physical", dice: "2 ".repeat(r.pool.total).trim() });
        else await session.cancelRoll(r.id);
      }
    });
  }
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, a: 1,
};

/**
 * Sums of money in a reply, however the GM writes them: "8,000 nuyen", "¥8000", "8k", "8 thousand each" or "Eight thousand each".
 * Only amounts of a thousand or more, so a count of dice or minutes is not taken for pay.
 */
export function payFigures(text: string): number[] {
  const found: number[] = [];
  const words = Object.keys(NUMBER_WORDS).join("|");
  const amount = new RegExp(`(?<![\\w,])(\\d{1,3}(?:,\\d{3})+|\\d+|(?:(?:${words})\\b(?:[- ](?:${words})\\b)*)(?: hundred)?)\\s*(thousand|k\\b)?`, "gi");
  for (const m of text.matchAll(amount)) {
    const [, figure, thousand] = m;
    let n = /\d/.test(figure!) ? Number(figure!.replace(/,/g, "")) : figure!.toLowerCase().split(/[- ]/).reduce((sum, w) => (w === "hundred" ? sum * 100 : sum + (NUMBER_WORDS[w] ?? 0)), 0);
    if (thousand) n *= 1000;
    if (n >= 1000) found.push(n);
  }
  return found;
}

const read = (store: CampaignStore, name: string) => readFile(join(store.dir, name), "utf8").catch(() => "");
const sessionState = (session: GameSession) => session.snapshot().session;

async function main() {
  const store = new CampaignStore(await mkdtemp(join(tmpdir(), "shadow-run-continuity-")));
  await store.saveParty(demoParty);
  await mkdir(store.dir, { recursive: true });
  await writeFile(join(store.dir, MEMORY_FILES.bible), BIBLE);
  await writeFile(join(store.dir, MEMORY_FILES.npcs), NPCS);
  await writeFile(join(store.dir, MEMORY_FILES.log), LOG);
  note(`campaign folder: ${store.dir}`);
  const { session, close } = await open(store);

  // ---- session 1 ----
  const opening = await turn("session 1 opens, with a character to meet", store, session, () =>
    session.start("Meet Mr. Kesler, a nervous fixer who offers the team a courier job at Mama Rose's noodle stand."),
  );
  check("the GM opens session 1", opening.length > 40 && sessionState(session).number === 1, `${opening.length} characters`);
  check("the GM names the fixer from the mission", /kesler/i.test(opening));
  await clearRolls(store, session);

  const pitch = await turn("the fixer makes his offer", store, session, () =>
    session.say("kira", "I sit across from Mr. Kesler and ask him straight: who is the courier, and exactly how much does the job pay?"),
  );
  await clearRolls(store, session);
  const payment = payFigures(pitch)[0];
  note(payment ? `(INFO) the pay named in session 1: ${payment}` : "(INFO) no payment figure was named in session 1; the pay-consistency check is skipped");

  await turn("a second player adds to the scene", store, session, () =>
    session.say("doc", "Doc watches the door and Kesler's hands, and asks who Kesler works for."),
  );
  await clearRolls(store, session);
  const firstGm = session.gmSessionId;
  check("session 1 has its own GM conversation", !!firstGm, firstGm);

  // ---- the save ----
  const saveAck = await session.wrapUp();
  check("the table can save between turns", saveAck.ok, saveAck.ok ? undefined : saveAck.error);
  const before = await lastId(store);
  console.log("\n=== the save ===");
  await session.whenIdle();
  const duringSave = await gmSince(store, before);
  console.log(duringSave ? duringSave.replace(/^/gm, "  GM: ") : "  (the GM said nothing)");
  check("the session was saved", sessionState(session).phase === "ended", JSON.stringify(sessionState(session)));
  check("the GM kept quiet at the save instead of closing the scene", duringSave.length < 400, `${duringSave.length} characters`);
  note(`(INFO) end_session was called ${toolCalls.filter((t) => t === "end_session").length} time(s); the log check below is what counts`);

  const log = await read(store, MEMORY_FILES.log);
  const logged = parseSessions(log).filter((s) => s.number === 1);
  check("the log has exactly one entry for session 1", logged.length === 1, `${logged.length}`);
  check("the entry says what happened", (logged[0]?.body.length ?? 0) > 80 && /kesler/i.test(logged[0]?.body ?? ""), `${logged[0]?.body.length ?? 0} characters`);
  if (logged[0]) note(`(INFO) the end of the write-up, which should say where the scene stands: ...${logged[0].body.slice(-260).replace(/\s+/g, " ")}`);
  const npcs = parseNpcs(MEMORY_FILES.npcs, await read(store, MEMORY_FILES.npcs));
  const kesler = npcs.find((n) => /kesler/i.test(n.name));
  check("Mr. Kesler is in the NPC tracker", !!kesler, kesler ? `${kesler.name}: ${kesler.status}, ${kesler.role}` : npcs.map((n) => n.name).join(", "));
  if (kesler) note(`(INFO) his stats: ${kesler.stats || "none given"}; notes: ${kesler.notes || "none"}`);
  const rose = npcs.find((n) => /mama rose/i.test(n.name));
  // The GM may add to her notes and change her role or status as the story moves; the owner's own note must stay, word for word.
  check("Mama Rose keeps the note the owner wrote", rose?.notes.includes("HAND: knows everyone's order") ?? false, rose ? `notes: ${rose.notes}` : "gone");
  if (rose) note(`(INFO) Mama Rose's role and status now: ${rose.role} | ${rose.status} (the owner wrote: Runs the noodle stand | Ally)`);
  const history = await Promise.all(["kira", "doc"].map(async (id) => (JSON.parse(await read(store, `characters/${id}.json`)) as { history?: unknown[] }).history?.length ?? 0));
  check("each character's sheet has the run in its history", history.every((n) => n === 1), history.join(", "));
  const copies = await readdir(join(store.dir, "characters", "history")).catch(() => [] as string[]);
  check("a dated copy of each old sheet was kept", copies.length >= 2, copies.join(", "));
  const marker = (await store.recentEntries(100)).findLast((e) => e.kind === "session" && e.event === "end");
  check("the story shows the save", !!marker, marker && marker.kind === "session" ? `summary ${marker.summary?.length ?? 0} characters` : undefined);

  // ---- session 2: the story carries on with the next words, in a new GM conversation ----
  const next = await turn("the story carries on with the next words", store, session, () =>
    session.say("kira", "I look around for the man who hired us. Where are we, and who is across the table from me?"),
  );
  check("the next words begin session 2", sessionState(session).number === 2 && sessionState(session).phase !== "ended", JSON.stringify(sessionState(session)));
  check("session 2 is a new GM conversation", !!session.gmSessionId && session.gmSessionId !== firstGm, session.gmSessionId);
  check("the GM brings Mr. Kesler back by name", /kesler/i.test(next));
  await clearRolls(store, session);

  const again = await turn("asking about the offer again", store, session, () =>
    session.say("doc", "I ask Mr. Kesler to repeat the offer, and the payment, so there is no confusion."),
  );
  if (payment) check("the pay is the same as in session 1", payFigures(again).includes(payment), `session 1 said ${payment}; session 2 said ${payFigures(again).join(", ") || "no figure"}`);
  await clearRolls(store, session);

  // ---- nothing the owner wrote was lost ----
  const files = { bible: await read(store, MEMORY_FILES.bible), npcs: await read(store, MEMORY_FILES.npcs), log: await read(store, MEMORY_FILES.log) };
  const all = `${files.bible}\n${files.npcs}\n${files.log}`;
  const missing = HAND.filter((line) => !all.includes(line));
  check("every line the owner wrote by hand is still there, word for word", missing.length === 0, missing.length ? `missing: ${missing.join(" | ")}` : undefined);
  check("the thread the owner listed is still in the bible", parseThreads(files.bible).some((t) => /train fallout/i.test(t.title)));
  check("the log still begins with the owner's own history", files.log.indexOf("Prior History") < files.log.indexOf("## Session 1"));
  await close();

  console.log("\n=== tools the GM used ===");
  const counts = new Map<string, number>();
  for (const t of toolCalls) counts.set(t, (counts.get(t) ?? 0) + 1);
  console.log(`  ${[...counts].map(([t, n]) => `${t} x${n}`).join(", ") || "none"}`);
  console.log("\n=== checks ===");
  for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
  console.log(`\nmodel ${model}, effort ${effort}; about $${cost.toFixed(3)} at API prices (not charged on a plan); five-hour window ${usage} used`);
  console.log(`campaign folder kept for reading: ${store.dir}`);
  process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
}

if (process.argv[1]?.endsWith("check-continuity.ts")) main().catch((err) => {
  console.error(err);
  process.exit(1);
});
