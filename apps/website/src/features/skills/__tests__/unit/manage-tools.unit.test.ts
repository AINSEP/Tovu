import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import type { SurfaceEmitter } from "@jini-ai/core";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { installSkill, listManagedSkills } from "@jini-ai/agentic/skills/site/install-service";

import { createFakeClock } from "../../../../__tests__/support/fake-clock.js";
import { buildSkillsManageRegistrations } from "../../manage-tools.js";

const WORKSPACE = "workspace-local";
const TOOL = "skill_incident_response";
const MD = "---\nname: incident-response\ndescription: Respond to outages.\n---\nAlways check ownership.\n";

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const dir = await mkdtemp(path.join(tmpdir(), "skills-manage-tool-"));
  const previous = process.env.TOVU_SKILLS_DIR;
  process.env.TOVU_SKILLS_DIR = dir;
  t.after(async () => { if (previous === undefined) delete process.env.TOVU_SKILLS_DIR; else process.env.TOVU_SKILLS_DIR = previous; await rm(dir, { recursive: true, force: true }); });
  const deps = testSiteLayoutContext({ workspaceId: WORKSPACE, authorize: async () => ({ allowed: true, reason: "matched" }) });
  await installSkill(testSiteLayoutContext({ workspaceId: WORKSPACE, files: [{ path: "SKILL.md", contentBase64: Buffer.from(MD).toString("base64") }] }));
  const surfaces = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createFakeClock({ startIso: "2026-10-01T00:00:00.000Z" }), idGenerator: { newId: () => "exchange-skills" }, defaultChannel: "mcp-ui" });
  const registrations = buildSkillsManageRegistrations({ deps, surfaces: { surfaceExchanges: surfaces, assertChatDeleteAllowed: async () => {} } });
  const call = (id: string, input: unknown, options: { emitSurface?: SurfaceEmitter } = {}) => registrations.find(r => r.descriptor.id === id)!.handler(
    { executionId: "e1", principal: { id: "principal-1" }, run: { id: "r1" }, input, signal: new AbortController().signal }, options);
  const installed = () => listManagedSkills(testSiteLayoutContext({ workspaceId: WORKSPACE }));
  return { surfaces, call, installed };
}

test("lists installed skills and turns one off through the Skills screen's service", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.call("skills_list", {}), { skills: await f.installed() });
  await f.call("skills_set_enabled", { toolId: TOOL, enabled: false });
  assert.equal((await f.installed())[0]?.enabled, false);
});

test("removes a skill only after the person confirms the card", async (t) => {
  const f = await fixture(t);
  await assert.rejects(Promise.resolve(f.call("skills_uninstall", { toolId: TOOL })));
  assert.equal((await f.installed()).length, 1, "no dialog channel, nothing removed");
  const emitSurface: SurfaceEmitter = async () => {
    setImmediate(() => { f.surfaces.deliver({ exchangeId: "exchange-skills", principalId: "principal-1", params: { decision: "confirm" } }, { toolId: "skills_uninstall" }); });
  };
  assert.deepEqual(await f.call("skills_uninstall", { toolId: TOOL }, { emitSurface }), { removed: true, toolId: TOOL });
  assert.deepEqual(await f.installed(), []);
});
