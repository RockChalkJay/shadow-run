import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * What a campaign remembers between sessions, kept as markdown files in the campaign's folder, in the layout a table keeps
 * them by hand: a bible with the standing plot threads, an NPC tracker, an append-only session log, and the GM's private mission
 * notes. The system reads and rewrites only the thread list, the NPC table and the active mission, and appends to the log and to the
 * finished missions; every other word of a file is kept as it was written.
 */
export const MEMORY_FILES = { bible: "campaign-bible.md", npcs: "npc-tracker.md", log: "session-log.md", missions: "mission-notes.md" } as const;

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
/** A thread's title as it is written: on one line, and without the `**` that mark it out. */
const titleText = (title: string) => oneLine(title).replace(/\*\*/g, "");

// ---- standing plot threads --------------------------------------------------------------------------------------------------

/** One numbered item under "Standing Plot Threads": `1. **Title** — what is going on`. */
export interface Thread {
  number: number;
  title: string;
  /** Everything after the title: the status and what is going on, as written. */
  text: string;
}

const THREADS_HEADING = /^##\s+Standing Plot Threads\s*$/i;
const ITEM = /^(\d+)\.\s+\*\*(.+?)\*\*\s*(?:[—–-]+\s*)?(.*)$/;

interface ThreadItem extends Thread {
  /** The lines the item takes up in the file, from its first line to its last. */
  from: number;
  to: number;
}

/** Where the thread section is and the numbered items in it; text that is not an item is left alone. */
function threadSection(lines: readonly string[]): { heading: number; end: number; items: ThreadItem[] } | null {
  const heading = lines.findIndex((line) => THREADS_HEADING.test(line));
  if (heading === -1) return null;
  let end = lines.findIndex((line, i) => i > heading && /^#{1,2}\s/.test(line));
  if (end === -1) end = lines.length;
  const items: ThreadItem[] = [];
  for (let i = heading + 1; i < end; i++) {
    const match = ITEM.exec(lines[i]!);
    if (!match) continue;
    let to = i;
    // An item goes on over the indented lines that follow it.
    while (to + 1 < end && /^\s+\S/.test(lines[to + 1]!)) to++;
    const text = oneLine([match[3]!, ...lines.slice(i + 1, to + 1)].join(" "));
    items.push({ number: Number(match[1]), title: match[2]!.trim(), text, from: i, to });
    i = to;
  }
  return { heading, end, items };
}

/** The standing plot threads, in the order the file lists them. */
export function parseThreads(text: string): Thread[] {
  const section = threadSection(text.split("\n"));
  return (section?.items ?? []).map(({ number, title, text: body }) => ({ number, title, text: body }));
}

const threadLine = (number: number, title: string, text: string) => `${number}. **${titleText(title)}** — ${oneLine(text)}`;

/** The file with a thread added, or the one of that title (any capitals) rewritten in place; nothing else in it changes. */
export function withThread(file: string, thread: { title: string; text: string }): string {
  const lines = file.split("\n");
  const section = threadSection(lines);
  if (!section) {
    const body = file.trim() === "" ? "# Campaign Bible\n" : file.replace(/\s*$/, "\n");
    return `${body}\n## Standing Plot Threads\n\n${threadLine(1, thread.title, thread.text)}\n`;
  }
  const same = section.items.find((item) => item.title.toLowerCase() === titleText(thread.title).toLowerCase());
  if (same) {
    lines.splice(same.from, same.to - same.from + 1, threadLine(same.number, same.title, thread.text));
    return lines.join("\n");
  }
  const number = Math.max(0, ...section.items.map((item) => item.number)) + 1;
  const last = section.items.at(-1);
  if (last) {
    lines.splice(last.to + 1, 0, threadLine(number, thread.title, thread.text));
  } else {
    // No items yet: put the first after the heading and its blank line.
    const at = lines[section.heading + 1] === "" ? section.heading + 2 : section.heading + 1;
    const next = lines[at];
    lines.splice(at, 0, threadLine(number, thread.title, thread.text), ...(next !== undefined && next !== "" ? [""] : []));
  }
  return lines.join("\n");
}

// ---- NPC tracker --------------------------------------------------------------------------------------------------------------

export interface Npc {
  name: string;
  role: string;
  /** Alive, Dead, Burned, Ally, Enemy or Unknown, as the file's legend says; any words are kept. */
  status: string;
  /** What a returning character needs to be rolled for: "PR 5, Body 5, Willpower 4". */
  stats: string;
  notes: string;
}

const NPC_HEADER = ["Name", "Role/Affiliation", "Status", "Stats", "Notes"];

interface Table {
  /** Index of the header line, and of the last line of the table. */
  from: number;
  to: number;
  header: string[];
  rows: string[][];
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replace(/\\\|/g, "|").trim());

const isSeparator = (line: string) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line);

/** The tables in the file: a header line, a separator line, and the rows after them. */
function scanTables(lines: readonly string[]): Array<{ from: number; to: number; header: string[] }> {
  const found: Array<{ from: number; to: number; header: string[] }> = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.trim().startsWith("|") || lines[i + 1] === undefined || !isSeparator(lines[i + 1]!)) continue;
    let to = i + 1;
    while (to + 1 < lines.length && lines[to + 1]!.trim().startsWith("|")) to++;
    found.push({ from: i, to, header: cells(lines[i]!) });
    i = to;
  }
  return found;
}

/** The NPC table: the first table with a Name column. A file with tables and none like that is refused, with the line of the first. */
function findTable(lines: readonly string[], file: string): Table | null {
  const tables = scanTables(lines);
  if (tables.length === 0) return null;
  const table = tables.find((t) => column(t.header, "name") !== -1);
  if (!table) throw new Error(`${file} line ${tables[0]!.from + 1}: the table has no Name column`);
  const rows: string[][] = [];
  for (let at = table.from + 2; at <= table.to; at++) {
    const row = cells(lines[at]!);
    if (row.length > table.header.length) throw new Error(`${file} line ${at + 1} has ${row.length} columns, and the table has ${table.header.length}; fix it by hand and try again`);
    rows.push([...row, ...Array(table.header.length - row.length).fill("")]);
  }
  return { from: table.from, to: table.to, header: table.header, rows };
}

const column = (header: readonly string[], ...names: string[]) => header.findIndex((cell) => names.some((name) => cell.toLowerCase().startsWith(name)));

const escapeCell = (text: string) => oneLine(text).replace(/\|/g, "\\|");
const renderRow = (row: readonly string[]) => `| ${row.map(escapeCell).join(" | ")} |`;
const renderTable = (header: readonly string[], rows: readonly string[][]) => [renderRow(header), `| ${header.map(() => ":---").join(" | ")} |`, ...rows.map(renderRow)];

const isPlaceholder = (row: readonly string[]) => /^\(.*\)$/.test(row[0] ?? "") && row.slice(1).every((cell) => cell === "");

/** The NPCs in the tracker's table. */
export function parseNpcs(file: string, text: string): Npc[] {
  const table = findTable(text.split("\n"), file);
  if (!table) return [];
  const at = {
    name: column(table.header, "name"),
    role: column(table.header, "role"),
    status: column(table.header, "status"),
    stats: column(table.header, "stats"),
    notes: column(table.header, "notes"),
  };
  const get = (row: readonly string[], i: number) => (i === -1 ? "" : (row[i] ?? ""));
  return table.rows
    .filter((row) => !isPlaceholder(row))
    .map((row) => ({ name: get(row, at.name), role: get(row, at.role), status: get(row, at.status), stats: get(row, at.stats), notes: get(row, at.notes) }));
}

/**
 * The file with an NPC added to the table, or the row of that name (any capitals) updated with the parts given; the other rows
 * and every line outside the table keep their words. A Stats column is added if the table does not have one.
 */
export function withNpc(file: string, text: string, npc: Partial<Npc> & { name: string }): string {
  if (text.trim() === "") {
    return `${["# NPC Tracker", "", "Status legend: **Alive / Dead / Burned / Ally / Enemy / Unknown**", "", ...renderTable(NPC_HEADER, [npcRow(NPC_HEADER, npc)])].join("\n")}\n`;
  }
  const lines = text.split("\n");
  const table = findTable(lines, file);
  if (!table) {
    const body = text.replace(/\s*$/, "\n");
    return `${body}\n${renderTable(NPC_HEADER, [npcRow(NPC_HEADER, npc)]).join("\n")}\n`;
  }
  let { header, rows } = table;
  if (column(header, "stats") === -1) {
    const before = column(header, "notes");
    const insertAt = before === -1 ? header.length : before;
    header = [...header.slice(0, insertAt), "Stats", ...header.slice(insertAt)];
    rows = rows.map((row) => [...row.slice(0, insertAt), "", ...row.slice(insertAt)]);
  }
  const nameAt = column(header, "name");
  const existing = rows.find((row) => row[nameAt]!.toLowerCase() === oneLine(npc.name).toLowerCase());
  if (existing) {
    const updated = npcRow(header, npc, existing);
    rows = rows.map((row) => (row === existing ? updated : row));
  } else {
    rows = [...rows.filter((row) => !isPlaceholder(row)), npcRow(header, npc)];
  }
  lines.splice(table.from, table.to - table.from + 1, ...renderTable(header, rows));
  return lines.join("\n");
}

/**
 * A table row for an NPC: the parts given, over the row it replaces if there is one; a new NPC's status is Unknown until it is said.
 * Notes are only ever added to: a new note goes after what the row already says (the owner's words included), unless it is already there.
 */
function npcRow(header: readonly string[], npc: Partial<Npc> & { name: string }, was?: readonly string[]): string[] {
  const row = was ? [...was] : header.map(() => "");
  const parts: Array<[string[], string | undefined]> = [
    [["name"], was ? undefined : npc.name],
    [["role"], npc.role],
    [["status"], npc.status ?? (was ? undefined : "Unknown")],
    [["stats"], npc.stats],
    [["notes"], npc.notes],
  ];
  const notesAt = column(header, "notes");
  const had = was && notesAt !== -1 ? was[notesAt]!.trim() : "";
  if (npc.notes !== undefined && had !== "") parts[4]![1] = withNote(had, npc.notes);
  for (const [names, value] of parts) {
    const at = column(header, ...names);
    if (at !== -1 && value !== undefined) row[at] = value;
  }
  return row;
}

/** The notes a row already has, with a new note after them; a note that is already there, or empty, changes nothing. */
function withNote(had: string, note: string): string {
  const added = oneLine(note);
  // An empty note is found in any text, so it changes nothing either.
  if (had.toLowerCase().includes(added.toLowerCase())) return had;
  return `${had.replace(/[.!?]?$/, (end) => end || ".")} ${added}`;
}

// ---- session log --------------------------------------------------------------------------------------------------------------

/** One session in the log, as written: its heading, and everything under it up to the next session. */
export interface LoggedSession {
  number: number;
  heading: string;
  body: string;
}

const SESSION_HEADING = /^##\s+Session\s+(\d+)\b/i;

export function parseSessions(text: string): LoggedSession[] {
  const lines = text.split("\n");
  const sessions: LoggedSession[] = [];
  for (let i = 0; i < lines.length; i++) {
    const match = SESSION_HEADING.exec(lines[i]!);
    if (!match) continue;
    let end = lines.findIndex((line, j) => j > i && /^##\s/.test(line));
    if (end === -1) end = lines.length;
    // A trailing rule between entries belongs to neither.
    const body = lines.slice(i + 1, end).join("\n").replace(/\n+---\s*$/, "").trim();
    sessions.push({ number: Number(match[1]), heading: lines[i]!.replace(/^##\s+/, "").trim(), body });
    i = end - 1;
  }
  return sessions;
}

export interface SessionEntry {
  /** The next number if left out. */
  number?: number;
  /** The real date, YYYY-MM-DD. */
  date: string;
  /** The date and time in the story. */
  fictionDate?: string;
  summary: string;
  /** Key rolls and how they came out. */
  rolls?: string;
  /** What changed: karma, nuyen, gear, condition, notoriety. */
  consequences?: string;
}

/** Text for under a session's heading: a line that starts like a heading is escaped, so it cannot be read as another session. */
const inBody = (text: string) => text.trim().replace(/^(#{1,6})(\s)/gm, "\\$1$2");

/** The log with a session added at the end; the sessions already in it are never touched, and a number may be used once. */
export function withSession(text: string, entry: SessionEntry): { text: string; number: number } {
  const existing = parseSessions(text);
  const number = entry.number ?? Math.max(0, ...existing.map((s) => s.number)) + 1;
  if (existing.some((s) => s.number === number)) throw new Error(`Session ${number} is already in the log, which is append-only`);
  const block = [
    `## Session ${number} — ${oneLine(entry.date)}${entry.fictionDate ? ` (in fiction: ${oneLine(entry.fictionDate)})` : ""}`,
    "",
    inBody(entry.summary),
    ...(entry.rolls?.trim() ? ["", `**Key rolls:** ${inBody(entry.rolls)}`] : []),
    ...(entry.consequences?.trim() ? ["", `**Consequences:** ${inBody(entry.consequences)}`] : []),
  ].join("\n");
  const start = text.trim() === "" ? "# Session Log\n\nAppend-only. Newest session at the bottom.\n\n---" : text.replace(/\s*$/, "");
  return { text: `${start}\n\n${block}\n`, number };
}

// ---- mission notes ----------------------------------------------------------------------------------------------------------

/** The GM's private plan for the job in hand: what the players do not know yet. */
export interface Mission {
  title: string;
  plan: string;
}

const ACTIVE = /^##\s+Active mission:\s*(.*)$/i;
const FINISHED = /^##\s+Finished missions\s*$/i;

/** Where a level-two section that starts at `from` ends: the next `## ` heading, or the end of the file. */
function sectionEnd(lines: readonly string[], from: number): number {
  const next = lines.findIndex((line, i) => i > from && /^##\s/.test(line));
  return next === -1 ? lines.length : next;
}

/** The active mission in the notes, or null when there is none. */
export function parseMission(text: string): Mission | null {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => ACTIVE.test(line));
  if (at === -1) return null;
  const title = ACTIVE.exec(lines[at]!)![1]!.trim();
  return { title, plan: lines.slice(at + 1, sectionEnd(lines, at)).join("\n").trim() };
}

/**
 * The notes with a mission planned, updated or finished. The active mission is the one `## Active mission: <title>` section;
 * a new plan with another title sets the old one aside under `## Finished missions` instead of losing it, and so does finishing.
 * Everything else in the file is left as it was written.
 */
export function withMission(text: string, mission: { title: string; plan?: string | undefined; done?: boolean | undefined; outcome?: string | undefined }, date: string): string {
  let lines = (text.trim() === "" ? "# Mission Notes\n\nThe GM's private plans for the job in hand. Players: no peeking.\n" : text).replace(/\s*$/, "").split("\n");
  const title = oneLine(mission.title);
  const old = parseMission(lines.join("\n"));
  const at = lines.findIndex((line) => ACTIVE.test(line));
  const same = old !== null && old.title.toLowerCase() === title.toLowerCase();
  // Finishing a mission that is not the active one changes nothing; the caller says so.
  if (mission.done && !same) return text;
  const shelve: string[] = [];
  if (old && at !== -1 && (mission.done || !same)) {
    const how = mission.done ? `finished ${date}` : `set aside ${date}`;
    const plan = mission.done && mission.plan !== undefined ? inBody(mission.plan) : old.plan;
    shelve.push(`### ${old.title} (${how})`, "", plan, ...(mission.done && mission.outcome ? ["", `**Outcome:** ${oneLine(mission.outcome)}`] : []));
  }
  if (at !== -1) {
    const end = sectionEnd(lines, at);
    lines = [...lines.slice(0, at), ...lines.slice(end)];
    while (lines.length > 0 && lines.at(-1)!.trim() === "") lines.pop();
  }
  if (!mission.done) {
    // A heading in the plan is escaped, as in the log, so it cannot split the section.
    const block = [`## Active mission: ${title}`, "", inBody(mission.plan ?? "")];
    const finished = lines.findIndex((line) => FINISHED.test(line));
    if (finished === -1) lines = [...lines, "", ...block];
    else lines = [...lines.slice(0, finished), ...block, "", ...lines.slice(finished)];
  }
  if (shelve.length > 0) {
    let finished = lines.findIndex((line) => FINISHED.test(line));
    if (finished === -1) {
      lines = [...lines, "", "## Finished missions"];
      finished = lines.length - 1;
    }
    const end = sectionEnd(lines, finished);
    let insertAt = end;
    while (insertAt > finished + 1 && lines[insertAt - 1]!.trim() === "") insertAt--;
    lines = [...lines.slice(0, insertAt), "", ...shelve, ...(end < lines.length ? [""] : []), ...lines.slice(end)];
  }
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n")}\n`;
}

// ---- the files on disk --------------------------------------------------------------------------------------------------------

/** A campaign's memory files, read and written one change at a time. */
export class CampaignMemory {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(readonly dir: string) {}

  private path(name: string) {
    return join(this.dir, name);
  }

  /** Runs `job` after every earlier change has finished, whether or not it succeeded. */
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.chain.then(job, job);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async read(name: string): Promise<string> {
    try {
      return await readFile(this.path(name), "utf8");
    } catch (err) {
      if (isMissing(err)) return "";
      throw new Error(`${this.path(name)} could not be read: ${(err as Error).message}`);
    }
  }

  private async write(name: string, text: string): Promise<void> {
    await mkdir(dirname(this.path(name)), { recursive: true });
    const tmp = `${this.path(name)}.${process.pid}.tmp`;
    await writeFile(tmp, text);
    await rename(tmp, this.path(name));
  }

  async threads(): Promise<Thread[]> {
    await this.chain;
    return parseThreads(await this.read(MEMORY_FILES.bible));
  }

  setThread(thread: { title: string; text: string }): Promise<void> {
    return this.enqueue(async () => this.write(MEMORY_FILES.bible, withThread(await this.read(MEMORY_FILES.bible), thread)));
  }

  async npcs(): Promise<Npc[]> {
    await this.chain;
    return parseNpcs(this.path(MEMORY_FILES.npcs), await this.read(MEMORY_FILES.npcs));
  }

  setNpc(npc: Partial<Npc> & { name: string }): Promise<void> {
    return this.enqueue(async () => this.write(MEMORY_FILES.npcs, withNpc(this.path(MEMORY_FILES.npcs), await this.read(MEMORY_FILES.npcs), npc)));
  }

  async sessions(): Promise<LoggedSession[]> {
    await this.chain;
    return parseSessions(await this.read(MEMORY_FILES.log));
  }

  async mission(): Promise<Mission | null> {
    await this.chain;
    return parseMission(await this.read(MEMORY_FILES.missions));
  }

  setMission(mission: Parameters<typeof withMission>[1], date: string): Promise<void> {
    return this.enqueue(async () => this.write(MEMORY_FILES.missions, withMission(await this.read(MEMORY_FILES.missions), mission, date)));
  }

  /** Adds an NPC to the tracker if no one of that name is there; one already there is left exactly as it is. */
  ensureNpc(npc: Partial<Npc> & { name: string }): Promise<void> {
    return this.enqueue(async () => {
      const file = this.path(MEMORY_FILES.npcs);
      const text = await this.read(MEMORY_FILES.npcs);
      if (parseNpcs(file, text).some((n) => n.name.toLowerCase() === oneLine(npc.name).toLowerCase())) return;
      await this.write(MEMORY_FILES.npcs, withNpc(file, text, npc));
    });
  }

  /** Adds a session to the log and says which number it got. */
  logSession(entry: SessionEntry): Promise<number> {
    return this.enqueue(async () => {
      const { text, number } = withSession(await this.read(MEMORY_FILES.log), entry);
      await this.write(MEMORY_FILES.log, text);
      return number;
    });
  }
}

// ---- what the GM is told -----------------------------------------------------------------------------------------------------

/** Most threads, NPCs and characters of a session's text a brief carries; the rest the GM can recall. */
const BRIEF = { threads: 12, npcs: 40, thread: 220, session: 900, mission: 1500 } as const;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** One NPC as a line: "Name (role): Status. Stats." */
export function npcLine(n: Npc): string {
  return `${n.name}${n.role ? ` (${n.role})` : ""}: ${n.status || "Unknown"}.${n.stats ? ` ${n.stats}.` : ""}`;
}

/**
 * What a GM starting a new conversation is told of the campaign so far, kept short: the threads, one line for each NPC, and how the
 * last session ended. Empty when there is nothing noted. The recall tool has the detail.
 */
export function formatBrief(threads: readonly Thread[], npcs: readonly Npc[], sessions: readonly LoggedSession[], mission: Mission | null = null): string {
  const last = sessions.at(-1);
  if (threads.length === 0 && npcs.length === 0 && !last && !mission) return "";
  const out = ["CAMPAIGN MEMORY. This is what the table's notes say happened before this conversation began. Treat it as true and carry on from it; use the recall tool for more on anything."];
  if (threads.length > 0) {
    out.push("", "Standing plot threads:");
    for (const t of threads.slice(0, BRIEF.threads)) out.push(`- ${t.title}: ${clip(t.text, BRIEF.thread)}`);
    if (threads.length > BRIEF.threads) out.push(`- and ${threads.length - BRIEF.threads} more`);
  }
  if (npcs.length > 0) {
    out.push("", "Non-player characters the party has met:");
    for (const n of npcs.slice(0, BRIEF.npcs)) out.push(`- ${clip(npcLine(n), 200)}`);
    if (npcs.length > BRIEF.npcs) out.push(`- and ${npcs.length - BRIEF.npcs} more`);
  }
  if (last) out.push("", `Last session, ${last.heading}:`, clip(last.body, BRIEF.session));
  if (mission) out.push("", `Your private plan for the mission in hand, "${mission.title}" (never tell the players; recall it with what: mission for all of it):`, clip(mission.plan, BRIEF.mission));
  return out.join("\n");
}

/** The brief for a campaign, read from its files. */
export async function memoryBrief(memory: CampaignMemory): Promise<string> {
  const [threads, npcs, sessions, mission] = await Promise.all([memory.threads(), memory.npcs(), memory.sessions(), memory.mission()]);
  return formatBrief(threads, npcs, sessions, mission);
}

/** The campaign's notes read back to the GM, as it asked: an NPC, all of them, the threads, or the last few sessions. */
export function recallText(
  ask: { what: "npc" | "npcs" | "threads" | "sessions" | "mission"; name?: string | undefined; last?: number | undefined },
  notes: { threads: readonly Thread[]; npcs: readonly Npc[]; sessions: readonly LoggedSession[]; mission?: Mission | null },
): { ok: boolean; text: string } {
  switch (ask.what) {
    case "npc": {
      if (!ask.name) return { ok: false, text: "Say which character: give their name." };
      const wanted = oneLine(ask.name).toLowerCase();
      const found = notes.npcs.find((n) => n.name.toLowerCase() === wanted) ?? notes.npcs.find((n) => n.name.toLowerCase().includes(wanted));
      if (!found) {
        const known = notes.npcs.slice(0, 30).map((n) => n.name);
        return { ok: false, text: `No one called "${ask.name}" is in the notes.${known.length > 0 ? ` Noted so far: ${known.join(", ")}.` : " No one is noted yet."}` };
      }
      return { ok: true, text: `${npcLine(found)}${found.notes ? ` Notes: ${found.notes}` : ""}` };
    }
    case "npcs":
      return { ok: true, text: notes.npcs.length === 0 ? "No non-player characters are noted yet." : notes.npcs.slice(0, 60).map((n) => `- ${npcLine(n)}`).join("\n") };
    case "threads":
      return { ok: true, text: notes.threads.length === 0 ? "No plot threads are noted yet." : notes.threads.map((t) => `${t.number}. ${t.title}: ${t.text}`).join("\n") };
    case "sessions": {
      const last = notes.sessions.slice(-Math.min(ask.last ?? 1, 5));
      return { ok: true, text: last.length === 0 ? "No sessions are logged yet." : last.map((s) => `${s.heading}\n${clip(s.body, 1500)}`).join("\n\n") };
    }
    case "mission":
      return notes.mission ? { ok: true, text: `Your private plan for "${notes.mission.title}" (never tell the players):\n${notes.mission.plan}` } : { ok: true, text: "No mission is planned. Plan one with plan_mission." };
  }
}
