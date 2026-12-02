import type { CharacterSheet, GmEvent } from "@shadow-run/shared";

export interface ToolReply {
  ok: boolean;
  /** Text handed back to the GM as the tool's result. */
  text: string;
}

/** What the GM may do during a turn. Everything it does that touches dice goes through here. */
export interface GmTools {
  requestRoll(input: unknown): Promise<ToolReply>;
  rollNpc(input: unknown): Promise<ToolReply>;
  /** Hurts someone. The target resists, and the system applies what gets through. */
  dealDamage(input: unknown): Promise<ToolReply>;
  /** One attack: the system rolls both sides, adds the net hits to the weapon's Damage Value, and hurts the defender. */
  attack(input: unknown): Promise<ToolReply>;
  /** Gives a player character a point of Edge for something that earned it in a confrontation. */
  awardEdge(input: unknown): Promise<ToolReply>;
  /** Begins a fight: the system rolls initiative for everyone named and keeps the order. */
  startCombat(input: unknown): Promise<ToolReply>;
  /** Adds people to a fight already under way. */
  joinCombat(input: unknown): Promise<ToolReply>;
  /** Moves the fight on to the next round; the order stands. */
  nextRound(): Promise<ToolReply>;
  endCombat(): Promise<ToolReply>;
  heal(input: unknown): Promise<ToolReply>;
  /** Writes down a non-player character in the campaign's notes, or updates what is written. */
  noteNpc(input: unknown): Promise<ToolReply>;
  /** Writes down a plot thread, or updates it. */
  noteThread(input: unknown): Promise<ToolReply>;
  /** Writes the GM's private plan for the mission in hand, or files it as finished. */
  planMission(input: unknown): Promise<ToolReply>;
  /** Looks a rule, an item, a spell or a detail of the setting up in the table's reference: the rulebooks, the list, and the web when asked. */
  lookupReference(input: unknown): Promise<ToolReply>;
  /** Adds an entry to the table's list, or corrects one. */
  addReference(input: unknown): Promise<ToolReply>;
  /** Reads the campaign's notes back: an NPC, all of them, the threads, or the last sessions. */
  recall(input: unknown): Promise<ToolReply>;
  /** Writes up the session in the log, once the table has asked to wrap up; the session is then over. */
  endSession(input: unknown): Promise<ToolReply>;
}

export interface GmTurnInput {
  /** `open` for the first turn of a session, `continue` after that. */
  kind: "open" | "continue";
  /** What happened at the table since the GM last spoke: what players said, how rolls came out. */
  text: string;
}

export interface GmTurnContext {
  turnId: number;
  /** The GM's own session from earlier turns, if there is one to pick up. */
  resumeId?: string;
  /** The conversation so far as plain text, for a GM that has to start a session over. */
  recap(): string;
  /** What the campaign's notes hold, for a GM starting a new conversation: threads, NPCs, the last session. Empty when nothing is noted. */
  brief?(): Promise<string>;
  /** Aborted when the turn is cancelled or runs too long. */
  signal: AbortSignal;
  onEvent(event: GmEvent): void;
  tools: GmTools;
}

/** Whatever plays the GM: the Claude CLI in play, a script in tests and demos. */
export interface GmDriver {
  /** Runs one turn. Resolves when it ends cleanly; rejects if it fails or is aborted. */
  takeTurn(input: GmTurnInput, ctx: GmTurnContext): Promise<void>;
  /** Gives the GM the party's sheets as they are now, after a run changed them. */
  refreshParty?(party: readonly CharacterSheet[]): Promise<void>;
  /** Releases anything the driver holds, such as a local server. */
  close?(): Promise<void>;
}
