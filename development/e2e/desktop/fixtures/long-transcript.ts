import { createHash } from "node:crypto";
import type { ChatMessage } from "@jini-ai/chat/core";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

const PROFILES = {
  smoke: { turns: 3, toolsPerTurn: 2, resultChars: 1024 },
  // Approximate the owner's 38-message / 713-tool observation without copying private chats.
  "long-chat": { turns: 19, toolsPerTurn: 38, resultChars: 4800 },
} as const;
export type TovuTranscriptProfile = keyof typeof PROFILES;
type ProfileShape = { turns: number; toolsPerTurn: number; resultChars: number };

function toolEvents({ turn, shape }: { turn: number; shape: ProfileShape }, _optional = {}): AgentEvent[] {
  return Array.from({ length: shape.toolsPerTurn }, (_, index) => {
    const id = `tovu-profile-${turn}-tool-${index}`;
    const marker = `Synthetic Tovu result ${turn}/${index}: café 🙂\n`;
    const filler = "Synthetic site content. ";
    return [
      { kind: "tool_use", id, name: "tovu_profile_read", input: { fixture: id, query: "Synthetic site content" } },
      { kind: "tool_result", toolUseId: id, isError: false, content: marker + filler.repeat(Math.ceil(shape.resultChars / filler.length)).slice(0, shape.resultChars) },
    ] satisfies AgentEvent[];
  }).flat();
}

function turnMessages({ turn, shape }: { turn: number; shape: ProfileShape }, _optional = {}): ChatMessage[] {
  const prefix = `tovu-profile-${String(turn).padStart(4, "0")}`;
  const createdAt = 1_700_000_000_000 + turn * 1000;
  const content = `Synthetic Tovu reply ${turn}: café 🙂.\n\n` + "A saved site review with repeatable detail. ".repeat(32);
  return [
    { id: `${prefix}-user`, role: "user", content: `Synthetic Tovu request ${turn}: review café 🙂 content.`, createdAt },
    { id: `${prefix}-assistant`, role: "assistant", content, createdAt: createdAt + 1,
      runStatus: "succeeded", events: [...toolEvents({ turn, shape }), { kind: "text", text: content }] },
  ];
}

/** Tovu-only packaged-site fixture. Uses today's published saved-message contract, no live run. */
export function makeTovuProfileTranscript({ profile }: { profile: TovuTranscriptProfile }, _optional = {}) {
  if (!Object.hasOwn(PROFILES, profile)) throw new Error("Unknown Tovu transcript profile; choose smoke or long-chat.");
  const shape = PROFILES[profile];
  const messages = Array.from({ length: shape.turns }, (_, index) => turnMessages({ turn: index + 1, shape })).flat();
  const serialized = JSON.stringify(messages);
  return { messages, metadata: {
    revision: 1, profile, messages: messages.length, toolCalls: shape.turns * shape.toolsPerTurn,
    contentBytes: messages.reduce((sum, row) => sum + Buffer.byteLength(row.content, "utf8"), 0),
    eventsBytes: messages.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row.events ?? []), "utf8"), 0),
    transcriptBytes: Buffer.byteLength(serialized, "utf8"),
    sha256: createHash("sha256").update(serialized, "utf8").digest("hex"),
  } };
}
export type TovuProfileTranscript = ReturnType<typeof makeTovuProfileTranscript>;
