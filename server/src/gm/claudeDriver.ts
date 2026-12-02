import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CharacterSheet, GmEvent } from "@shadow-run/shared";
import type { EdgeCatalog } from "../rules/index.js";
import { runGmTurn, type GmTurnOptions } from "./claudeProcess.js";
import type { GmDriver, GmTurnContext, GmTurnInput, ToolReply } from "./driver.js";
import { GM_MCP_NAME, GM_TOOL_NAMES, startGmMcpServer, type RunningMcpServer } from "./mcpServer.js";
import { privateDir, writePrivateFile } from "./privateDir.js";
import { buildSystemPrompt } from "./systemPrompt.js";

export interface ClaudeDriverOptions {
  party: readonly CharacterSheet[];
  premise?: string;
  edge?: EdgeCatalog;
  /** A model alias or name for the `claude` CLI. */
  model?: string;
  effort?: GmTurnOptions["effort"];
  claudeBin?: string;
  /** Where the GM process runs; made private to this user. */
  workDir?: string;
}

const NO_TURN: ToolReply = { ok: false, text: "No turn is in progress, so nothing was done. Do not call tools now." };

/**
 * The GM's own tools by the bare names a model calls when it cannot see them (`request_roll`, not `mcp__gm__request_roll`).
 * Another unknown name is a slip the GM corrects itself, and does not mean the tools are missing.
 */
const BARE_TOOL_NAMES = new Set(GM_TOOL_NAMES.map((name) => name.split("__").at(-1)!));

/** What the CLI says when asked to resume a session it no longer has. */
const LOST_SESSION = /no conversation found/i;

/** What a GM starting a conversation is told before the turn itself: what the campaign's notes hold, then the story so far. */
function startOverPrompt(brief: string, recap: string, text: string): string {
  return [
    brief,
    recap ? "Your memory of the earlier part of this session was lost, so the conversation so far is below, as the table saw it. Carry on from it and do not repeat it." : "",
    recap ? `--- The conversation so far ---\n${recap}\n--- End of the conversation so far ---` : "",
    text,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Plays the GM with the `claude` CLI on the owner's own login, one `claude -p` process per turn. */
export class ClaudeGmDriver implements GmDriver {
  private current: GmTurnContext | null = null;
  private party: readonly CharacterSheet[];

  private constructor(
    private readonly opts: ClaudeDriverOptions,
    private readonly mcp: RunningMcpServer,
    private readonly cwd: string,
    /** Where the system prompt and the tools configuration are kept, out of reach of other users and of the process list. */
    private readonly files: { systemPrompt: string; mcpConfig: string },
  ) {
    this.party = opts.party;
  }

  /** Rewrites the system prompt with the sheets as they are now; the next turn of any conversation is sent it. */
  async refreshParty(party: readonly CharacterSheet[]): Promise<void> {
    this.party = party;
    await writePrivateFile(this.files.systemPrompt, buildSystemPrompt({ ...this.opts, party }));
  }

  static async start(opts: ClaudeDriverOptions): Promise<ClaudeGmDriver> {
    const cwd = await privateDir(opts.workDir ?? join(tmpdir(), "shadow-run-gm"));
    // The tools server outlives any one turn, so it asks the driver which turn is current each time it is called.
    let driver: ClaudeGmDriver | undefined;
    const mcp = await startGmMcpServer({
      requestRoll: (input) => driver?.current?.tools.requestRoll(input) ?? Promise.resolve(NO_TURN),
      rollNpc: (input) => driver?.current?.tools.rollNpc(input) ?? Promise.resolve(NO_TURN),
      dealDamage: (input) => driver?.current?.tools.dealDamage(input) ?? Promise.resolve(NO_TURN),
      attack: (input) => driver?.current?.tools.attack(input) ?? Promise.resolve(NO_TURN),
      planMission: (input) => driver?.current?.tools.planMission(input) ?? Promise.resolve(NO_TURN),
      lookupReference: (input) => driver?.current?.tools.lookupReference(input) ?? Promise.resolve(NO_TURN),
      addReference: (input) => driver?.current?.tools.addReference(input) ?? Promise.resolve(NO_TURN),
      awardEdge: (input) => driver?.current?.tools.awardEdge(input) ?? Promise.resolve(NO_TURN),
      startCombat: (input) => driver?.current?.tools.startCombat(input) ?? Promise.resolve(NO_TURN),
      joinCombat: (input) => driver?.current?.tools.joinCombat(input) ?? Promise.resolve(NO_TURN),
      nextRound: () => driver?.current?.tools.nextRound() ?? Promise.resolve(NO_TURN),
      endCombat: () => driver?.current?.tools.endCombat() ?? Promise.resolve(NO_TURN),
      heal: (input) => driver?.current?.tools.heal(input) ?? Promise.resolve(NO_TURN),
      noteNpc: (input) => driver?.current?.tools.noteNpc(input) ?? Promise.resolve(NO_TURN),
      noteThread: (input) => driver?.current?.tools.noteThread(input) ?? Promise.resolve(NO_TURN),
      recall: (input) => driver?.current?.tools.recall(input) ?? Promise.resolve(NO_TURN),
      endSession: (input) => driver?.current?.tools.endSession(input) ?? Promise.resolve(NO_TURN),
    });
    const files = { systemPrompt: join(cwd, "system-prompt.md"), mcpConfig: join(cwd, "mcp.json") };
    await writePrivateFile(files.systemPrompt, buildSystemPrompt(opts));
    await writePrivateFile(files.mcpConfig, JSON.stringify({ mcpServers: { [GM_MCP_NAME]: { type: "http", url: mcp.url, headers: mcp.headers } } }));
    driver = new ClaudeGmDriver(opts, mcp, cwd, files);
    return driver;
  }

  async takeTurn(input: GmTurnInput, ctx: GmTurnContext): Promise<void> {
    this.current = ctx;
    try {
      // With no session to resume, such as a game started from a saved scenario, the GM is told what its notes hold and what has happened so far.
      const fresh = ctx.resumeId === undefined;
      const brief = fresh ? ((await ctx.brief?.()) ?? "") : "";
      const recap = fresh ? ctx.recap() : "";
      await this.attempt(brief || recap ? startOverPrompt(brief, recap, input.text) : input.text, ctx, ctx.resumeId, input.text);
    } finally {
      this.current = null;
    }
  }

  /**
   * Runs the turn once. If the model calls a tool the CLI says it does not have, it could not see the GM's tools, and a conversation
   * that has been told so keeps failing; so the turn is stopped at once, before the GM narrates the failure, and tried once more in a
   * new conversation, told what it had already said. The conversation's id is passed on only once the turn is known to have its tools.
   */
  private async attempt(prompt: string, ctx: GmTurnContext, sessionId: string | undefined, text: string, retried = false): Promise<void> {
    let session: Extract<GmEvent, { type: "session" }> | undefined;
    let produced = false;
    let said = "";
    let missing: string | undefined;
    let failure: string | undefined;

    for await (const event of runGmTurn({
      prompt,
      cwd: this.cwd,
      ...(sessionId !== undefined && { sessionId }),
      systemPromptFile: this.files.systemPrompt,
      model: this.opts.model ?? "sonnet",
      ...(this.opts.effort && { effort: this.opts.effort }),
      tools: [],
      allowedTools: GM_TOOL_NAMES,
      mcpConfigFile: this.files.mcpConfig,
      ...(this.opts.claudeBin && { claudeBin: this.opts.claudeBin }),
      signal: ctx.signal,
    })) {
      if (event.type === "error") {
        failure = event.message;
        continue;
      }
      if (event.type === "tool_missing" && BARE_TOOL_NAMES.has(event.name)) {
        missing = event.name;
        break;
      }
      if (event.type === "tool_missing") continue;
      if (event.type === "session") {
        session = event;
        continue;
      }
      if (event.type === "text") said += event.text;
      if (event.type === "text" || event.type === "tool_use") produced = true;
      ctx.onEvent(event);
    }

    if (missing !== undefined) {
      const loaded = session?.tools ? session.tools.join(", ") || "none" : "not reported";
      const servers = session?.mcpServers?.map((s) => `${s.name} ${s.status}`).join(", ") || "not reported";
      console.warn(`The GM called "${missing}", which the claude CLI says it does not have. Tools it reported: ${loaded}. Tool servers: ${servers}.`);
      if (!retried && !ctx.signal.aborted) {
        const begun = said.trim() ? `You had already begun this turn, and the table heard:\n${said.trim()}\nCarry on from there without saying it again.` : "";
        const name = `mcp__${GM_MCP_NAME}__${missing}`;
        const hint = `A tool is called by its full name. Your last attempt called "${missing}", which does not exist; the tool is ${name}.`;
        return this.attempt(startOverPrompt((await ctx.brief?.()) ?? "", ctx.recap(), [hint, text, begun].filter(Boolean).join("\n\n")), ctx, undefined, text, true);
      }
      throw new Error("The GM could not use its tools (the claude CLI did not give them to it), so it could not roll or keep track of anything. Retry; if it keeps happening, restart the server.");
    }
    if (session) ctx.onEvent(session);

    if (failure !== undefined) {
      // A session the CLI no longer has is not the table's problem: start over from what was said.
      if (sessionId !== undefined && !session && LOST_SESSION.test(failure) && !ctx.signal.aborted) {
        console.warn("The GM's earlier session is gone; starting a new one from the transcript.");
        return this.attempt(startOverPrompt((await ctx.brief?.()) ?? "", ctx.recap(), prompt), ctx, undefined, text, retried);
      }
      throw new Error(failure);
    }
    if (!produced) throw new Error("The GM did not answer.");
  }

  async close(): Promise<void> {
    await this.mcp.close();
  }
}
