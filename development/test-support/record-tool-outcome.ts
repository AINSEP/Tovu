import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { threadId } from "node:worker_threads";

const ids = new Set<string>();
const dir = path.resolve(import.meta.dirname, "../coverage/tool-evidence");

/** Call after asserting the outcome of a real tool invocation, never just after scheduling it. */
export function recordToolOutcome(toolId: string): void {
  if (ids.has(toolId)) return;
  ids.add(toolId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${process.pid}-${threadId}.json`), JSON.stringify([...ids].sort()) + "\n");
}
