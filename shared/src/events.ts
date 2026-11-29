/** Events produced while the GM (a `claude -p` process) takes one turn. */
export type GmEvent =
  /** The CLI's session; `tools` and `mcpServers` are what it says it loaded, kept for finding out why a tool was missing. */
  | { type: "session"; sessionId: string; tools?: string[]; mcpServers?: Array<{ name: string; status: string }> }
  /** The CLI told the GM it has no tool of this name: the GM could not see its tools, so the turn cannot be played. */
  | { type: "tool_missing"; name: string }
  /** A new block of narration begins; start a new paragraph if text is already showing. */
  | { type: "text_block_start" }
  | { type: "text"; text: string }
  | { type: "tool_use"; name: string; input: unknown }
  | { type: "rate_limit"; fiveHourUtilization: number; resetsAt: number }
  | { type: "done"; sessionId: string; costUsd: number; stopReason: string }
  | { type: "error"; message: string };
