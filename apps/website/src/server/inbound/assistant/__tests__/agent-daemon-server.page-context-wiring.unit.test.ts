import assert from "node:assert/strict";
import test from "node:test";
import { buildPageContextPromptBlock } from "#src/assistant/run-page-context";
import { createRunActiveContextStore } from "@jini-ai/daemon/http";
import { captureDaemonRun } from "./helpers/daemon-source.js";

/**
 * @file Proves `agent-daemon-server.ts`'s `onStarted` actually puts the decoded `pageContext` into
 * the run's prompt — the wiring half of the 2026-09-16 "the assistant doesn't know which page I'm
 * on" fix. `run-page-context.unit.test.ts` pins the block itself; a correct block that `onStarted`
 * never renders is this repo's dominant defect shape (a correct primitive, an unwired call site).
 *
 * The test runs the actual handler without starting a daemon or opening a SQLite connection.
 */

test("onStarted forwards page context and the operator's words to the executor", async () => {
  const pageContext = {
    path: "/pages/distinctive-page", section: "pages", view: "page-editor",
    entry: { kind: "page", id: "distinctive-page", title: "Distinctive landing page" },
  };
  const runActiveContexts = createRunActiveContextStore();
  const input = await captureDaemonRun({ prompt: "Please edit this page.", pageContext }, { runActiveContexts, agentsMdPresent: true });
  assert.equal(input.prompt, `${buildPageContextPromptBlock({ context: pageContext })}\n\nPlease edit this page.`);
  // The same decoded screen is what `GET /api/active` answers from while the run is live.
  const active = runActiveContexts.read();
  assert.equal(active.active, true);
  assert.deepEqual(active.active && active.pageContext, pageContext);
});
