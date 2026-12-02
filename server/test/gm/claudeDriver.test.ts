import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeGmDriver, type ClaudeDriverOptions } from "../../src/gm/claudeDriver.js";
import type { GameSession, SessionOptions } from "../../src/game/session.js";
import { always, newSession, party, rollInput, tempStore } from "../helpers.js";

const FAKE_GM = fileURLToPath(new URL("../fake-claude-gm.mjs", import.meta.url));

type Step = { say: string } | { tool: string; args: unknown } | { missingTool: string } | { hang: true };
interface Turn {
  sessionId?: string;
  lostSession?: boolean;
  initTools?: string[];
  initMcp?: Array<{ name: string; status: string }>;
  steps: Step[];
}

const open: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  for (const thing of open.splice(0).reverse()) await thing.close();
});

/** A session whose GM is the real driver talking to a scripted stand-in for the `claude` CLI. */
async function table(script: Turn[], extra: Partial<ClaudeDriverOptions> = {}, sessionExtra: Partial<SessionOptions> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "sr-gm-"));
  const scriptFile = join(dir, "script.json");
  const logFile = join(dir, "log.jsonl");
  await writeFile(scriptFile, JSON.stringify(script));
  vi.stubEnv("FAKE_GM_SCRIPT", scriptFile);
  vi.stubEnv("FAKE_GM_LOG", logFile);

  const workDir = join(dir, "work");
  const driver = await ClaudeGmDriver.start({ party, claudeBin: FAKE_GM, workDir, ...extra });
  // The system's dice are fixed (no hits, no glitch) so replies that quote them have one shape.
  const made = await newSession(driver, { d6: always(3), ...sessionExtra });
  open.push(driver, made.session);

  const records = async (): Promise<Array<Record<string, any>>> => {
    const text = await readFile(logFile, "utf8").catch(() => "");
    return text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  };
  const starts = async () => (await records()).filter((r) => r.kind === "start");
  const tools = async () => (await records()).filter((r) => r.kind === "tool");
  return { ...made, driver, workDir, records, starts, tools };
}

const requestedId = (events: Array<{ type: string }>) =>
  (events.find((e) => e.type === "roll.requested") as unknown as { request: { id: string } }).request.id;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a turn with the CLI", () => {
  it("shows the GM's words, puts its roll on the table, and holds for the dice", async () => {
    const t = await table([
      { steps: [{ say: "The guard turns." }, { tool: "request_roll", args: rollInput() }] },
      { steps: [{ say: "You slip by." }] },
    ]);
    await t.session.start();
    await t.session.whenIdle();

    expect(t.events.filter((e) => e.type === "gm.text").map((e) => (e as { text: string }).text).join("")).toBe("The guard turns.");
    expect(t.session.snapshot().pendingRolls).toHaveLength(1);
    expect(t.session.snapshot().gm).toEqual({ phase: "waiting_for_rolls" });
    const [reply] = await t.tools();
    expect(reply).toMatchObject({ tool: "request_roll", isError: false });
    expect(reply?.text).toContain("End your turn now");

    await t.session.submitRoll(requestedId(t.events), { mode: "physical", dice: "6 5 3 1" });
    await t.session.whenIdle();

    const [first, second] = await t.starts();
    expect(second?.resume).toBe("fake-session-1");
    expect(first?.resume).toBeUndefined();
    expect(second?.stdin).toContain("ROLL RESULT. Kira: Sneak past the guard.");
    expect((await t.store.recentEntries(20)).filter((e) => e.kind === "gm").map((e) => (e as { text: string }).text)).toEqual([
      "The guard turns.",
      "You slip by.",
    ]);
    expect(t.session.gmSessionId).toBe("fake-session-1");
  });

  it("runs the CLI the way the table intends", async () => {
    const t = await table([{ steps: [{ say: "Hello." }] }], { model: "haiku" });
    await t.session.start();
    await t.session.whenIdle();

    const [run] = await t.starts();
    expect(run).toMatchObject({
      stdin: "BEGIN SESSION. Open the first scene.",
      model: "haiku",
      allowedTools: "mcp__gm__request_roll,mcp__gm__roll_npc,mcp__gm__attack,mcp__gm__deal_damage,mcp__gm__heal,mcp__gm__award_edge,mcp__gm__start_combat,mcp__gm__join_combat,mcp__gm__next_round,mcp__gm__end_combat,mcp__gm__note_npc,mcp__gm__note_thread,mcp__gm__plan_mission,mcp__gm__lookup_reference,mcp__gm__add_reference,mcp__gm__recall,mcp__gm__end_session",
      settingSources: "",
    });
    expect(run?.systemPrompt).toContain("Kira (id: kira)");
    expect(await realpath(run?.cwd)).toBe(await realpath(t.workDir));
  });

  it("keeps the prompt and the tools secret off the command line, in files only this user can read", async () => {
    const t = await table([{ steps: [{ say: "Hello." }] }]);
    await t.session.start();
    await t.session.whenIdle();

    const [run] = await t.starts();
    const commandLine = (run?.argv as string[]).join(" ");
    expect(commandLine).not.toContain("Bearer");
    expect(commandLine).not.toContain("Kira (id");
    expect(run?.systemPromptFile).toBe(join(t.workDir, "system-prompt.md"));
    expect(run?.mcpConfigArg).toBe(join(t.workDir, "mcp.json"));
    expect((await stat(run?.systemPromptFile)).mode & 0o777).toBe(0o600);
    expect((await stat(run?.mcpConfigArg)).mode & 0o777).toBe(0o600);
  });

  it("sends the prompt fresh every turn, so a resumed session does not keep the one it began with", async () => {
    const t = await table([{ steps: [{ say: "One." }] }, { steps: [{ say: "Two." }] }]);
    await t.session.start();
    await t.session.whenIdle();
    await t.session.say("kira", "again");
    await t.session.whenIdle();
    const runs = await t.starts();
    expect(runs.map((r) => r.snapshot)).toEqual(["off", "off"]);
    expect(runs[1]?.resume).toBe("fake-session-1");
  });

  it("writes the latest party and premise into the prompt each time it starts", async () => {
    const first = await table([{ steps: [{ say: "Hi." }] }]);
    const extra = {
      ...party[0]!,
      id: "razor",
      name: "Razor",
      notes: "Demo. Human face.",
    };
    const second = await ClaudeGmDriver.start({ party: [...party, extra], premise: "A courier vanishes.", claudeBin: FAKE_GM, workDir: first.workDir });
    open.push(second);
    const written = await readFile(join(first.workDir, "system-prompt.md"), "utf8");
    expect(written).toContain("Razor (id: razor)");
    expect(written).toContain("A courier vanishes.");
  });

  it("copes with a premise far longer than a command line could hold", async () => {
    const t = await table([{ steps: [{ say: "Hello." }] }], { premise: "Long background. ".repeat(20_000) });
    await t.session.start();
    await t.session.whenIdle();
    expect(t.session.snapshot().gm).toEqual({ phase: "idle" });
    const [run] = await t.starts();
    expect((run?.systemPrompt as string).length).toBeGreaterThan(300_000);
  });

  it("lets the GM know a roll was refused, and why, so it can correct itself", async () => {
    const t = await table([{ steps: [{ say: "Hm." }, { tool: "request_roll", args: rollInput({ characterId: "nobody" }) }] }]);
    await t.session.start();
    await t.session.whenIdle();
    const [reply] = await t.tools();
    expect(reply).toMatchObject({ isError: true });
    expect(reply?.text).toContain('There is no character "nobody"');
    expect(t.events.some((e) => e.type === "roll.requested")).toBe(false);
  });

  it("hurts an NPC through the tools server and gives the GM the report in the same turn", async () => {
    const target = { kind: "npc", id: "ganger-1", name: "Ganger", body: 3, willpower: 3 };
    const t = await table([{ steps: [{ tool: "deal_damage", args: { label: "Pistol shot", target, damageValue: 5, damageType: "physical" } }, { say: "He staggers." }] }]);
    await t.session.start();
    await t.session.whenIdle();
    const [reply] = await t.tools();
    expect(reply).toMatchObject({ tool: "deal_damage", isError: false });
    expect(reply?.text).toMatch(/^DAMAGE RESULT\. Pistol shot: 5 physical damage to Ganger\.\nGanger resisted with Body 3/);
    expect(t.session.snapshot().characters.find((c) => c.id === "ganger-1")).toBeDefined();
  });

  it("puts a player's resistance roll on the table, and tells the GM how they stand once it is answered", async () => {
    const t = await table([
      { steps: [{ tool: "deal_damage", args: { label: "Pistol shot", target: { kind: "pc", id: "kira" }, damageValue: 7, damageType: "physical" } }] },
      { steps: [{ say: "She grits her teeth." }] },
    ]);
    await t.session.start();
    await t.session.whenIdle();
    const [reply] = await t.tools();
    expect(reply?.text).toContain("Kira must roll Body to resist 7 physical damage");

    await t.session.submitRoll(requestedId(t.events), { mode: "physical", dice: "6 5 3 1 1" });
    await t.session.whenIdle();
    const [, second] = await t.starts();
    expect(second?.stdin).toContain("DAMAGE RESULT. Pistol shot: 7 physical damage to Kira.");
    expect(second?.stdin).toContain("Kira: Physical 5/11");
  });

  it("refuses a heal that has no healing roll behind it, through the tools server", async () => {
    const t = await table([{ steps: [{ tool: "heal", args: { rollId: "made-up", type: "stun", boxes: 2, reason: "A medkit" } }] }]);
    await t.session.start();
    await t.session.whenIdle();
    const [healed] = await t.tools();
    expect(healed).toMatchObject({ tool: "heal", isError: true });
    expect(healed?.text).toContain("No healing roll with that id has hits to spend this turn");
  });

  it("answers an NPC roll straight away with the system's dice", async () => {
    const t = await table([{ steps: [{ tool: "roll_npc", args: { label: "Ganger fires", pool: 5, threshold: 2 } }, { say: "Bullets fly." }] }]);
    await t.session.start();
    await t.session.whenIdle();
    const [reply] = await t.tools();
    expect(reply).toMatchObject({ tool: "roll_npc", isError: false });
    expect(reply?.text).toMatch(/^NPC ROLL\. Ganger fires: 5 dice: [1-6 ]+ = \d hits?\.\nThreshold 2: (SUCCESS|FAILURE)\.$/);
    expect((await t.store.recentEntries(10)).some((e) => e.kind === "npc")).toBe(true);
  });
});

describe("when the game has a transcript but no GM session to resume", () => {
  it("tells the GM the story so far, which a new campaign has none of", async () => {
    const first = await table([{ steps: [{ say: "Rain falls." }] }]);
    await first.session.start();
    await first.session.whenIdle();
    expect((await first.starts())[0]?.stdin).not.toContain("Carry on from it");

    // The state a saved scenario starts from: everything but the GM's session.
    const { claudeSessionId, ...state } = (await first.store.loadState())!;
    expect(claudeSessionId).toBeDefined();
    await first.store.saveState(state);

    const second = await table([{ steps: [{ say: "Back again." }] }, { steps: [{ say: "Still here." }] }], {}, { store: first.store });
    await second.session.say("kira", "hello");
    await second.session.whenIdle();
    await second.session.say("kira", "and now?");
    await second.session.whenIdle();

    const [run, later] = await second.starts();
    expect(run?.resume).toBeUndefined();
    expect(run?.stdin).toContain("GM: Rain falls.");
    expect(run?.stdin).toContain("Carry on from it");
    expect(run?.stdin.match(/Kira: hello/g)).toHaveLength(1);
    // Once the GM has a session again it is resumed, and the story is not repeated to it.
    expect(later?.resume).toBe("fake-session-1");
    expect(later?.stdin).not.toContain("Carry on from it");
  });
});

describe("the campaign's notes", () => {
  const BIBLE = "# Campaign Bible\n\n## Standing Plot Threads\n\n1. **The Train Fallout** — active. A corp noticed.\n";
  const NPCS = "| Name | Role/Affiliation | Status | Notes |\n| :--- | :--- | :--- | :--- |\n| Mr. Smith | Fixer | Ally | Pays on time |\n";

  /** A table whose campaign folder already has notes in it. */
  async function withNotes(script: Turn[]) {
    const store = await tempStore();
    await mkdir(store.dir, { recursive: true });
    await writeFile(join(store.dir, "campaign-bible.md"), BIBLE);
    await writeFile(join(store.dir, "npc-tracker.md"), NPCS);
    return table(script, {}, { store });
  }

  it("are written by the GM through the tool server", async () => {
    const store = await tempStore();
    const t = await table(
      [{ steps: [{ tool: "note_npc", args: { name: "Mr. Smith", role: "Fixer", status: "Ally" } }, { tool: "note_thread", args: { title: "Gang Beef", status: "active", summary: "Heating up." } }, { say: "Noted." }] }],
      {},
      { store },
    );
    await t.session.start();
    await t.session.whenIdle();
    expect((await t.tools()).map((r) => [r.tool, r.isError])).toEqual([["note_npc", false], ["note_thread", false]]);
    expect(await readFile(join(store.dir, "npc-tracker.md"), "utf8")).toContain("| Mr. Smith | Fixer | Ally |");
    expect(await readFile(join(store.dir, "campaign-bible.md"), "utf8")).toContain("1. **Gang Beef** — active. Heating up.");
  });

  it("are given to a GM that starts a new conversation, ahead of the turn", async () => {
    const t = await withNotes([{ steps: [{ say: "Rain falls." }] }]);
    await t.session.start();
    await t.session.whenIdle();
    const [run] = await t.starts();
    expect(run?.stdin).toMatch(/^CAMPAIGN MEMORY\./);
    expect(run?.stdin).toContain("- The Train Fallout: active. A corp noticed.");
    expect(run?.stdin).toContain("- Mr. Smith (Fixer): Ally.");
    expect(run?.stdin.endsWith("BEGIN SESSION. Open the first scene.")).toBe(true);
    expect(run?.stdin).not.toContain("Carry on from it");
  });

  it("are not repeated to a GM whose conversation goes on", async () => {
    const t = await withNotes([{ steps: [{ say: "Rain falls." }] }, { steps: [{ say: "A guard turns." }] }]);
    await t.session.start();
    await t.session.whenIdle();
    await t.session.say("kira", "I wait.");
    await t.session.whenIdle();
    const [, second] = await t.starts();
    expect(second?.resume).toBe("fake-session-1");
    expect(second?.stdin).not.toContain("CAMPAIGN MEMORY");
  });

  it("are given again, before the story so far, when the GM's session is lost", async () => {
    const t = await withNotes([{ steps: [{ say: "Rain falls." }] }, { lostSession: true, steps: [] }, { steps: [{ say: "Back again." }] }]);
    await t.session.start();
    await t.session.whenIdle();
    await t.session.say("kira", "hello");
    await t.session.whenIdle();
    const [, , fresh] = await t.starts();
    expect(fresh?.resume).toBeUndefined();
    expect(fresh?.stdin).toContain("CAMPAIGN MEMORY");
    expect(fresh?.stdin.indexOf("CAMPAIGN MEMORY")).toBeLessThan(fresh?.stdin.indexOf("GM: Rain falls."));
    expect(fresh?.stdin).toContain("Carry on from it");
  });

  it("are given to a GM with no session to resume even when there is no story yet to tell", async () => {
    const t = await withNotes([{ steps: [{ say: "Hello." }] }]);
    await t.session.say("kira", "hello");
    await t.session.whenIdle();
    expect((await t.starts())[0]?.stdin).toMatch(/^CAMPAIGN MEMORY\./);
  });
});

describe("sessions", () => {
  const WRITE_UP = { summary: "The team met Mr. Smith and took the courier job.", fictionDate: "Tue 14 Mar 2081, night" };

  it("end with the GM's write-up over the tool server, and the next begins as a new conversation that is told what the notes hold, and not the last session's chat", async () => {
    const t = await table([
      { steps: [{ say: "Rain falls." }] },
      { steps: [{ say: "The night goes quiet." }, { tool: "end_session", args: WRITE_UP }] },
      { steps: [{ say: "A new night." }] },
      { lostSession: true, steps: [] },
      { steps: [{ say: "Back again." }] },
    ]);
    await t.session.start();
    await t.session.whenIdle();
    await t.session.wrapUp();
    await t.session.whenIdle();
    expect((await t.tools()).map((r) => [r.tool, r.isError])).toEqual([["end_session", false]]);
    expect(t.session.snapshot().session).toEqual({ number: 1, phase: "ended" });

    await t.session.start("Steal the courier.");
    await t.session.whenIdle();
    const [first, wrap, second] = await t.starts();
    expect(wrap?.stdin).toContain("WRAP UP THE SESSION");
    expect(wrap?.resume).toBe("fake-session-1");
    expect(second?.resume).toBeUndefined();
    expect(second?.stdin).toMatch(/^CAMPAIGN MEMORY\./);
    expect(second?.stdin).toContain("Last session, Session 1");
    expect(second?.stdin).toContain("The team met Mr. Smith and took the courier job.");
    expect(second?.stdin).toContain("BEGIN SESSION 2.");
    expect(second?.stdin).toContain("What the table wants this session to be about: Steal the courier.");
    expect(second?.stdin).not.toContain("GM: Rain falls.");
    expect(second?.stdin).not.toContain("Carry on from it");
    expect(first?.stdin).toBe("BEGIN SESSION. Open the first scene.");
  });

  it("update the sheets the GM is told, so the next session's prompt has what the run earned", async () => {
    const t = await table([
      { steps: [{ say: "Rain falls." }] },
      { steps: [{ say: "Quiet." }, { tool: "end_session", args: { ...WRITE_UP, rewards: [{ characterId: "kira", karma: 4, nuyen: 3000, summary: "Carried the case across the sprawl." }] } }] },
      { steps: [{ say: "A new night." }] },
    ]);
    await t.session.start();
    await t.session.whenIdle();
    expect((await t.starts())[0]?.systemPrompt).not.toContain("Previous runs");
    await t.session.wrapUp();
    await t.session.whenIdle();
    expect((await t.tools()).map((r) => [r.tool, r.isError])).toEqual([["end_session", false]]);
    await t.session.start();
    await t.session.whenIdle();
    const [, , second] = await t.starts();
    expect(second?.systemPrompt).toContain("karma 4, total karma 4");
    expect(second?.systemPrompt).toContain("3000 nuyen");
    expect(second?.systemPrompt).toContain("Previous runs: Run 1");
    expect(second?.systemPrompt).toContain("Carried the case across the sprawl.");
  });

  it("are the only story a GM that lost its conversation is given again", async () => {
    const t = await table([
      { steps: [{ say: "Rain falls." }] },
      { steps: [{ say: "Quiet." }, { tool: "end_session", args: WRITE_UP }] },
      { steps: [{ say: "A new night." }] },
      { lostSession: true, steps: [] },
      { steps: [{ say: "Back again." }] },
    ]);
    await t.session.start();
    await t.session.whenIdle();
    await t.session.wrapUp();
    await t.session.whenIdle();
    await t.session.start();
    await t.session.whenIdle();
    await t.session.say("kira", "hello");
    await t.session.whenIdle();
    const fresh = (await t.starts()).at(-1);
    expect(fresh?.resume).toBeUndefined();
    expect(fresh?.stdin).toContain("GM: A new night.");
    expect(fresh?.stdin).not.toContain("GM: Rain falls.");
    expect(fresh?.stdin).toContain("Last session, Session 1");
  });
});

describe("when the GM's session is lost", () => {
  it("starts a new one from the transcript, without repeating what is already in the turn", async () => {
    const t = await table([
      { steps: [{ say: "Rain falls." }] },
      { lostSession: true, steps: [] },
      { steps: [{ say: "Back again." }] },
    ]);
    await t.session.start();
    await t.session.whenIdle();
    await t.session.say("kira", "hello");
    await t.session.whenIdle();

    const [, lost, fresh] = await t.starts();
    expect(lost?.resume).toBe("fake-session-1");
    expect(fresh?.resume).toBeUndefined();
    expect(fresh?.stdin).toContain("GM: Rain falls.");
    expect(fresh?.stdin).toContain("Carry on from it");
    expect(fresh?.stdin.match(/Kira: hello/g)).toHaveLength(1);
    expect(t.session.gmSessionId).toBe("fake-session-3");
    expect(t.session.snapshot().gm).toEqual({ phase: "idle" });
    expect((await t.store.recentEntries(20)).at(-1)).toMatchObject({ kind: "gm", text: "Back again." });
  });

  it("does not start over for some other failure", async () => {
    const t = await table([{ steps: [{ say: "Hi." }] }], { claudeBin: "/nonexistent/claude" });
    await t.session.say("kira", "hi");
    await t.session.whenIdle();
    expect(t.session.snapshot().gm).toMatchObject({ phase: "error", message: expect.stringContaining("Could not start claude") });
  });
});

describe("a turn that goes wrong", () => {
  it("is an error when the GM neither speaks nor acts, so the table is not left waiting", async () => {
    const t = await table([{ steps: [] }]);
    await t.session.say("kira", "hello?");
    await t.session.whenIdle();
    expect(t.session.snapshot().gm).toEqual({ phase: "error", message: "The GM did not answer." });
  });

  it("stops the process when the turn is cancelled", async () => {
    const t = await table([{ steps: [{ say: "One moment" }, { hang: true }] }]);
    await t.session.say("kira", "hi");
    await vi.waitFor(() => expect(t.events.some((e) => e.type === "gm.text")).toBe(true));
    const [run] = await t.starts();

    expect(t.session.cancelTurn()).toEqual({ ok: true });
    await t.session.whenIdle();

    expect(t.session.snapshot().gm).toEqual({ phase: "error", message: "The turn was cancelled." });
    await vi.waitFor(() => expect(() => process.kill(run?.pid, 0)).toThrow());
  });
});

describe("a GM that cannot see its tools", () => {
  // As in a real check: the model called request_roll by a bare name, the CLI said it had no such tool, and the GM then told the
  // table its dice were not working for the rest of that conversation.
  it("is stopped at once and tried again in a new conversation, told what the table already heard, and that conversation is kept", async () => {
    const t = await table([
      { sessionId: "s1", steps: [{ say: "Rain falls." }] },
      { steps: [{ say: "Kira reaches for the commlink." }, { missingTool: "request_roll" }, { say: "My dice tools are not responding." }] },
      { sessionId: "s2", steps: [{ tool: "request_roll", args: rollInput() }] },
    ]);
    await t.session.start();
    await t.session.whenIdle();
    await t.session.say("kira", "I lift the commlink.");
    await t.session.whenIdle();
    const [, broken, retry] = await t.starts();
    expect(broken?.resume).toBe("s1");
    expect(retry?.resume).toBeUndefined();
    expect(retry?.stdin).toContain("GM: Rain falls.");
    expect(retry?.stdin).toContain("Kira: I lift the commlink.");
    expect(retry?.stdin).toContain("You had already begun this turn, and the table heard:\nKira reaches for the commlink.");
    expect(retry?.stdin).toContain('A tool is called by its full name. Your last attempt called "request_roll", which does not exist; the tool is mcp__gm__request_roll.');
    const said = t.session.snapshot().transcript.filter((e) => e.kind === "gm").map((e) => (e as { text: string }).text);
    expect(said.join(" ")).not.toContain("not responding");
    expect(t.session.snapshot().pendingRolls).toHaveLength(1);
    expect(t.session.gmSessionId).toBe("s2");
    expect(t.session.snapshot().gm.phase).not.toBe("error");
  });

  it("tells the table plainly when the tools are still missing, and does not take up the new conversation that failed too", async () => {
    const t = await table([
      { sessionId: "s1", steps: [{ say: "Rain falls." }] },
      { sessionId: "s1", steps: [{ missingTool: "request_roll" }] },
      { sessionId: "s2", steps: [{ missingTool: "start_combat" }] },
    ]);
    await t.session.start();
    await t.session.whenIdle();
    await t.session.say("kira", "I lift the commlink.");
    await t.session.whenIdle();
    expect(await t.starts()).toHaveLength(3);
    const status = t.session.snapshot().gm;
    expect(status).toMatchObject({ phase: "error", message: expect.stringContaining("The GM could not use its tools") });
    expect(t.session.gmSessionId).not.toBe("s2");
  });

  it("lets the GM correct a name it only mistyped, without stopping the turn", async () => {
    const t = await table([{ steps: [{ missingTool: "roll_dice" }, { tool: "request_roll", args: rollInput() }] }]);
    await t.session.start();
    await t.session.whenIdle();
    expect(await t.starts()).toHaveLength(1);
    expect(t.session.snapshot().pendingRolls).toHaveLength(1);
  });

  it("says in the server's log which tools and tool servers the CLI reported, so the cause can be found", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const t = await table([
        { initTools: ["mcp__gm__recall"], initMcp: [{ name: "gm", status: "pending" }], steps: [{ missingTool: "request_roll" }] },
        { steps: [{ say: "Rain falls." }] },
      ]);
      await t.session.start();
      await t.session.whenIdle();
      expect(warn).toHaveBeenCalledWith('The GM called "request_roll", which the claude CLI says it does not have. Tools it reported: mcp__gm__recall. Tool servers: gm pending.');
    } finally {
      warn.mockRestore();
    }
  });
});

