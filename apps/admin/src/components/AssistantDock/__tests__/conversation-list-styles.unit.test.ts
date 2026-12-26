import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, it } from "vitest";
import dock from "../AssistantDock.tsx?raw";

const listCss = readFileSync(createRequire(import.meta.url).resolve("@jini-ai/chat/react/styles/conversation-list.css"), "utf8");

// The shell's dock.css no longer styles the conversation list, and only adjusts these base rules,
// so they have to load first.
it("loads the conversation list's base styles before the dock shell's own stylesheet", () => {
  const list = dock.indexOf('import "@jini-ai/chat/react/styles/conversation-list.css";');
  const shell = dock.indexOf("@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding");
  expect(list).toBeGreaterThanOrEqual(0);
  expect(list).toBeLessThan(shell);
  expect(listCss).toContain(".jini-conv-");
});
