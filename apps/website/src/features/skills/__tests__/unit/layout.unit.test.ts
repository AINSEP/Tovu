import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { resolveSkillLayout } from "@jini-ai/agentic/skills/site/layout";
import { SKILL_SITE_HOST } from "../../site-host.js";

/**
 * @file `resolveSkillLayout()` — where installed standalone Agent Skill folders live on disk.
 * Mirrors `agent-plugins/__tests__/unit/layout.unit.test.ts`'s own coverage shape, minus the
 * `packages`/`staging`/`pluginDataDir` assertions that module has and this one deliberately does
 * not — see `layout.ts`'s header for why this layout is flat, not content-addressed.
 */

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";

test("defaults to sites/<DEFAULT_SITE_NAME>/skills under the given cwd", () => {
  const layout = resolveSkillLayout({ cwd: "/srv/tovu-site", env: {}, host: SKILL_SITE_HOST });
  assert.equal(layout.root, path.resolve("/srv/tovu-site/sites/tovu-dev/skills"));
});

test("the default root follows TOVU_SITE, so a second local site gets its own skills tree", () => {
  const layout = resolveSkillLayout({ cwd: "/srv/tovu-site", env: { TOVU_SITE: "second-site" }, host: SKILL_SITE_HOST });
  assert.equal(layout.root, path.resolve("/srv/tovu-site/sites/second-site/skills"));
});

test("the default root follows TOVU_SITE_DIR — a site mounted outside the checkout keeps its skills", () => {
  // The regression this whole 2026-08-27 change exists for: before it, an installed skill lived at
  // `<cwd>/infra/skills` no matter where the SITE was, so a volume-mounted or relocated site
  // silently left its own skill folders behind in the repo checkout.
  const layout = resolveSkillLayout({ cwd: "/srv/tovu-site", env: { TOVU_SITE_DIR: "/var/lib/tovu/acme" }, host: SKILL_SITE_HOST });
  assert.equal(layout.root, path.resolve("/var/lib/tovu/acme/skills"));
});

test("TOVU_SKILLS_DIR overrides the default root", () => {
  const layout = resolveSkillLayout({ cwd: "/srv/tovu-site", env: { TOVU_SKILLS_DIR: "/var/lib/tovu/skills" }, host: SKILL_SITE_HOST });
  assert.equal(layout.root, "/var/lib/tovu/skills");
});

test("a relative TOVU_SKILLS_DIR is rejected", () => {
  assert.throws(
    () => resolveSkillLayout({ cwd: "/srv/tovu-site", env: { TOVU_SKILLS_DIR: "relative/path" }, host: SKILL_SITE_HOST }),
    { message: "TOVU_SKILLS_DIR must be an absolute path, got 'relative/path'" },
  );
});

test("forWorkspace roots the skills directory entirely under ws/<workspaceId>", () => {
  const layout = resolveSkillLayout({ cwd: "/srv/tovu-site", env: {}, host: SKILL_SITE_HOST });
  const ws = layout.forWorkspace({ workspaceId: WORKSPACE_ID });
  assert.equal(ws.root, path.join(layout.root, "ws", WORKSPACE_ID));
});

test("two workspaces resolve to entirely disjoint trees", () => {
  const layout = resolveSkillLayout({ cwd: "/srv/tovu-site", env: {}, host: SKILL_SITE_HOST });
  const a = layout.forWorkspace({ workspaceId: WORKSPACE_ID });
  const b = layout.forWorkspace({ workspaceId: OTHER_WORKSPACE_ID });

  assert.notEqual(a.root, b.root);
  assert.equal(path.relative(b.root, a.root).startsWith(".."), true);
});

test("forWorkspace accepts this instance's real, non-UUID workspace id", () => {
  const layout = resolveSkillLayout({ cwd: "/srv/tovu-site", env: {}, host: SKILL_SITE_HOST });
  const ws = layout.forWorkspace({ workspaceId: "workspace-local" });
  assert.equal(ws.root, path.resolve("/srv/tovu-site/sites/tovu-dev/skills/ws/workspace-local"));
});

test("forWorkspace normalizes an uppercase id to a lowercase path segment", () => {
  const layout = resolveSkillLayout({ cwd: "/srv/tovu-site", env: {}, host: SKILL_SITE_HOST });
  assert.equal(
    layout.forWorkspace({ workspaceId: "WORKSPACE-LOCAL" }).root,
    path.resolve("/srv/tovu-site/sites/tovu-dev/skills/ws/workspace-local"),
  );
});

test("forWorkspace rejects every shape that could escape or split the path segment", () => {
  const layout = resolveSkillLayout({ cwd: "/srv/tovu-site", env: {}, host: SKILL_SITE_HOST });
  for (const bad of ["../escape", "..", ".", "", "a/b", "a\\b", "a b", "-leading", "trailing-", "a--b", "a_b", "a".repeat(65)]) {
    assert.throws(
      () => layout.forWorkspace({ workspaceId: bad }),
      { message: `forWorkspace: '${bad}' is not a valid workspace id` },
      `expected '${bad}' to be rejected`,
    );
  }
});

test("the host reads the current skills override when layout is resolved without explicit env", t => {
  const previous = process.env.TOVU_SKILLS_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.TOVU_SKILLS_DIR;
    else process.env.TOVU_SKILLS_DIR = previous;
  });
  process.env.TOVU_SKILLS_DIR = '/isolated/first-skills';
  assert.equal(resolveSkillLayout({ cwd: '/srv/site', host: SKILL_SITE_HOST }).root, '/isolated/first-skills');
  process.env.TOVU_SKILLS_DIR = '/isolated/second-skills';
  assert.equal(resolveSkillLayout({ cwd: '/srv/site', host: SKILL_SITE_HOST }).root, '/isolated/second-skills');
});
