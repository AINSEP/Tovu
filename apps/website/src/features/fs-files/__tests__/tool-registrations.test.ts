import { testToolSurfaces } from "#src/__tests__/fixtures/tool-surfaces";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock } from "@jini-ai/platform/system";
import { testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ForbiddenError } from "@jini-ai/cms/core";

import { FS_LIST_FILES_TOOL_ID, FS_READ_FILE_TOOL_ID, FS_WRITE_FILES_TOOL_ID } from "@jini-ai/cms/fs-files/agent-tools";
import { MAX_FS_FILE_BYTES } from "../fs-files.js";
import { FS_ROOT_DESCRIPTORS, FS_ROOT_IDS, type FsRootId } from "../layout.js";
import { buildFsFilesRegistrations, getHostFsFilesAgentToolCatalog, type FsFilesToolDeps, contributeFsFilesTools, preparePickedFolderBatch, resolvePickedFolder } from "../tool-registrations.js";
import { fsFilesDerivedRisk } from "@jini-ai/cms/fs-files/tool-registrations";
import { setCustomFsRoot } from "@jini-ai/cms/fs-files/custom-root-store";

/**
 * @file The `fs_list_files`/`fs_read_file` registrations — their catalog shape, their permission
 * check, and the handler dispatch down to `fs-files.ts`'s real path containment. Mirrors
 * `features/site-evidence/__tests__/unit/tool-registrations.unit.test.ts`'s own structure.
 *
 * `resolveRoots` is overridden in every test below to point at a temp fixture tree instead of a real
 * `sites/<name>/` directory — see `FsFilesToolDeps.resolveRoots`'s own doc for why that seam exists.
 */

const PRINCIPAL_ID = "66666666-6666-4666-8666-666666666666";

function makeFixtureRoots(): { roots: Record<FsRootId, string>; agentPluginsDir: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-fsfiles-tool-"));
  const roots = Object.fromEntries(FS_ROOT_IDS.map((id) => [id, path.join(base, id)])) as Record<FsRootId, string>;
  // `site` is now the whole site directory (not a narrow "agent-plugins only" root), so the fixture
  // nests a realistic `agent-plugins/<plugin>/references/*` shape under it, same as production.
  const agentPluginsDir = path.join(roots.site, "agent-plugins");
  fs.mkdirSync(path.join(agentPluginsDir, "site-compliance", "references"), { recursive: true });
  fs.writeFileSync(path.join(agentPluginsDir, "site-compliance", "references", "checklist.template.md"), "# Checklist", "utf8");
  return { roots, agentPluginsDir };
}

function toolDeps(overrides: Partial<FsFilesToolDeps> = {}): FsFilesToolDeps {
  const { roots } = makeFixtureRoots();
  return testSiteLayoutContext({
    workspaceId: "workspace-local",
    siteBinding: { dir: roots.site },
    authorize: async () => ({ allowed: true }) as never,
    resolveRoots: () => roots,
    ...overrides,
  });
}

// biome-ignore lint/suspicious/noExplicitAny: ToolHandler's ctx type is owned by @jini-ai/cms/core and is not exported; a structural stand-in here would drift from it silently.
function toolContext(input: unknown, toolId: string): any {
  return { input, principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, tool: { id: toolId } };
}

function handlerFor(registrations: ReturnType<typeof buildFsFilesRegistrations>, toolId: string) {
  const registration = registrations.find((r) => r.descriptor.id === toolId);
  assert.ok(registration, `expected a registration for '${toolId}'`);
  return registration.handler;
}

// ---------------------------------------------------------------------------
// 1. Catalog shape.
// ---------------------------------------------------------------------------

test("the catalog declares exactly the two documented read tools, both read-only, both content.read-gated, plus the carded picked-folder write", () => {
  const catalog = getHostFsFilesAgentToolCatalog().filter((d) => d.name !== FS_WRITE_FILES_TOOL_ID);
  assert.equal(getHostFsFilesAgentToolCatalog().length, 3);
  assert.equal(catalog.length, 2);
  for (const definition of catalog) {
    assert.equal(definition.sideEffects, "none");
    assert.equal(definition.authorization.permission, "content.read");
    assert.equal(fsFilesDerivedRisk.get(definition.name), "none");
  }
  assert.deepEqual(
    catalog.map((d) => d.name).sort(),
    [FS_LIST_FILES_TOOL_ID, FS_READ_FILE_TOOL_ID],
  );
});

// The catalog is Jini's, bound in `tool-registrations.ts` to this host's roots and read ceiling: an
// unbound or mis-bound call would publish a root enum the handlers refuse, or a byte cap they do not
// enforce.
test("the host binding publishes this host's root enum, root descriptions and read ceiling", () => {
  const byId = new Map(getHostFsFilesAgentToolCatalog().map((d) => [d.name, d]));
  for (const id of [FS_LIST_FILES_TOOL_ID, FS_READ_FILE_TOOL_ID]) {
    const root = (byId.get(id)?.inputSchema as { properties: { root: { enum: string[]; description: string } } }).properties.root;
    assert.deepEqual(root.enum, [...FS_ROOT_IDS]);
    for (const descriptor of FS_ROOT_DESCRIPTORS) assert.ok(root.description.includes(`'${descriptor.id}': ${descriptor.description}`), descriptor.id);
  }
  assert.ok(byId.get(FS_READ_FILE_TOOL_ID)?.description.includes(`larger than ${MAX_FS_FILE_BYTES} bytes`));
});

// Owner 2026-10-27: `fs_write_files` (picked folder only, one card per batch) is the one write.
test("the catalog exposes no other write/edit/delete/rename tool", () => {
  const names = getHostFsFilesAgentToolCatalog().map((d) => d.name);
  for (const forbidden of ["fs_write_file", "fs_edit_file", "fs_delete_file", "fs_rename_file"]) {
    assert.ok(!names.includes(forbidden), `'${forbidden}' must not exist in this domain`);
  }
});

test("fs_read_file's schema requires both root and path; fs_list_files requires only root", () => {
  const byId = new Map(getHostFsFilesAgentToolCatalog().map((d) => [d.name, d]));
  const readSchema = byId.get(FS_READ_FILE_TOOL_ID)?.inputSchema as Record<string, unknown>;
  const listSchema = byId.get(FS_LIST_FILES_TOOL_ID)?.inputSchema as Record<string, unknown>;
  assert.deepEqual(readSchema.required, ["root", "path"]);
  assert.deepEqual(listSchema.required, ["root"]);
  assert.equal(readSchema.additionalProperties, false);
  assert.equal(listSchema.additionalProperties, false);
  const properties = listSchema.properties as Record<string, unknown>;
  assert.deepEqual(Object.keys(properties).sort(), ["cursor", "depth", "limit", "path", "recursive", "root"]);
});

// ---------------------------------------------------------------------------
// 2. Handler dispatch — permission gate.
// ---------------------------------------------------------------------------

for (const toolId of [FS_LIST_FILES_TOOL_ID, FS_READ_FILE_TOOL_ID]) {
  test(`${toolId} refuses a denied principal before resolving readable fixture roots`, async () => {
    const requests: unknown[] = [];
    let resolutions = 0;
    const { roots } = makeFixtureRoots();
    const deps = toolDeps({
      authorize: async (request) => {
        requests.push(request);
        return { allowed: false, reason: "no_grant" } as never;
      },
      resolveRoots: () => { resolutions++; return roots; },
    });
    await assert.rejects(
      () => handlerFor(buildFsFilesRegistrations(deps, testToolSurfaces()), toolId)(toolContext({ root: "site", path: "agent-plugins/site-compliance/references/checklist.template.md" }, toolId)),
      (error) => error instanceof ForbiddenError && error.permission === "content.read",
    );
    assert.equal(resolutions, 0);
    assert.deepEqual(requests, [{ principalId: PRINCIPAL_ID, permission: "content.read", workspaceId: "workspace-local", entityType: "fs-root", entityId: "site" }]);
  });

  test(`${toolId} forwards the full authorization context`, async () => {
    const expected = { principalId: PRINCIPAL_ID, permission: "content.read", workspaceId: "workspace-local", entityType: "fs-root", entityId: "site" };
    const requests: unknown[] = [];
    const deps = toolDeps({ authorize: async (request) => {
      requests.push(request);
      return { allowed: JSON.stringify(request) === JSON.stringify(expected), reason: "no_grant" } as never;
    } });
    await handlerFor(buildFsFilesRegistrations(deps, testToolSurfaces()), toolId)(toolContext({ root: "site", path: toolId === FS_LIST_FILES_TOOL_ID ? "agent-plugins" : "agent-plugins/site-compliance/references/checklist.template.md" }, toolId));
    assert.deepEqual(requests, [expected]);
  });
}

// ---------------------------------------------------------------------------
// 3. Handler dispatch — real reads through fs-files.ts.
// ---------------------------------------------------------------------------

test("fs_list_files explicitly recurses to a real fixture file through the injected resolveRoots seam", async () => {
  const deps = toolDeps();
  const registrations = buildFsFilesRegistrations(deps, testToolSurfaces());
  const handler = handlerFor(registrations, FS_LIST_FILES_TOOL_ID);

  const result = (await handler(toolContext({ root: "site", path: "agent-plugins", recursive: true }, FS_LIST_FILES_TOOL_ID))) as {
    files: string[];
    truncated: boolean;
  };
  assert.equal(result.truncated, false);
  assert.deepEqual(result.files, ["site-compliance/references/checklist.template.md"]);
});

test("fs_read_file reads a real fixture file's content through the injected resolveRoots seam", async () => {
  const deps = toolDeps();
  const registrations = buildFsFilesRegistrations(deps, testToolSurfaces());
  const handler = handlerFor(registrations, FS_READ_FILE_TOOL_ID);

  const result = (await handler(
    toolContext({ root: "site", path: "agent-plugins/site-compliance/references/checklist.template.md" }, FS_READ_FILE_TOOL_ID),
  )) as { content: string };
  assert.equal(result.content, "# Checklist");
});

test("an unrecognized root is refused with the schema attached, not a raw lookup failure", async () => {
  const deps = toolDeps();
  const registrations = buildFsFilesRegistrations(deps, testToolSurfaces());
  const handler = handlerFor(registrations, FS_READ_FILE_TOOL_ID);

  await assert.rejects(
    () => handler(toolContext({ root: "not-a-real-root", path: "x.txt" }, FS_READ_FILE_TOOL_ID)),
    /is not a recognized root/,
  );
});

test("a traversal attempt through the real handler (not just the unit-level resolveFsFilePath) is refused", async () => {
  const deps = toolDeps();
  const registrations = buildFsFilesRegistrations(deps, testToolSurfaces());
  const handler = handlerFor(registrations, FS_READ_FILE_TOOL_ID);

  await assert.rejects(
    () => handler(toolContext({ root: "site", path: "../../../etc/passwd" }, FS_READ_FILE_TOOL_ID)),
    /resolves outside the allowed root/,
  );
});

test("a 'secrets' path segment is refused through the real handler", async () => {
  const deps = toolDeps();
  const registrations = buildFsFilesRegistrations(deps, testToolSurfaces());
  const handler = handlerFor(registrations, FS_READ_FILE_TOOL_ID);

  await assert.rejects(
    () => handler(toolContext({ root: "site", path: "secrets/token.txt" }, FS_READ_FILE_TOOL_ID)),
    /denied path segment/,
  );
});

// ---------------------------------------------------------------------------
// 4. The operator-set `custom` root.
// ---------------------------------------------------------------------------

// s5 owner brief supersedes e0d811ab0 only for the owner-picked external read grant.
test("site agents refuse repo and other-site selectors while allowing picked-folder reads", async () => {
  const { roots } = makeFixtureRoots();
  const outside = path.dirname(roots.site);
  fs.writeFileSync(path.join(outside, "outside-canary.txt"), "OUTSIDE_CANARY_CONTENT");
  const deps = toolDeps({ siteBinding: { dir: roots.site }, resolveRoots: () => ({ ...roots, custom: outside }) });
  for (const toolId of [FS_LIST_FILES_TOOL_ID, FS_READ_FILE_TOOL_ID]) {
    const handler = handlerFor(buildFsFilesRegistrations(deps, testToolSurfaces()), toolId);
    await assert.rejects(() => handler(toolContext({ root: "repo", path: "outside-canary.txt" }, toolId)));
    await assert.rejects(() => handler(toolContext({ root: "site", path: "outside-canary.txt", site: "another-site" }, toolId)), /active site/);
  }
  const registrations = buildFsFilesRegistrations(deps, testToolSurfaces());
  const read = await handlerFor(registrations, FS_READ_FILE_TOOL_ID)(toolContext({ root: "custom", path: "outside-canary.txt" }, FS_READ_FILE_TOOL_ID)) as { content: string };
  assert.equal(read.content, "OUTSIDE_CANARY_CONTENT");
  const listing = await handlerFor(registrations, FS_LIST_FILES_TOOL_ID)(toolContext({ root: "custom" }, FS_LIST_FILES_TOOL_ID));
  assert.ok(JSON.stringify(listing).includes("outside-canary.txt"));
  await assert.rejects(() => handlerFor(registrations, FS_READ_FILE_TOOL_ID)(toolContext({ root: "custom", path: "../unpicked.txt" }, FS_READ_FILE_TOOL_ID)), /folder button/);
});

test("an in-site custom root reads normally without exposing a sibling canary", async () => {
  const { roots } = makeFixtureRoots();
  const custom = path.join(roots.site, "custom");
  fs.mkdirSync(custom);
  fs.writeFileSync(path.join(custom, "inside.txt"), "INSIDE_CANARY");
  fs.writeFileSync(path.join(path.dirname(roots.site), "outside-canary.txt"), "OUTSIDE_CANARY_CONTENT");
  const deps = toolDeps({ siteBinding: { dir: roots.site }, resolveRoots: () => ({ ...roots, custom }) });
  const registrations = buildFsFilesRegistrations(deps, testToolSurfaces());
  const listed = await handlerFor(registrations, FS_LIST_FILES_TOOL_ID)(toolContext({ root: "custom" }, FS_LIST_FILES_TOOL_ID));
  assert.ok(!JSON.stringify(listed).includes("outside-canary"));
  const read = await handlerFor(registrations, FS_READ_FILE_TOOL_ID)(toolContext({ root: "custom", path: "inside.txt" }, FS_READ_FILE_TOOL_ID)) as { content: string };
  assert.equal(read.content, "INSIDE_CANARY");
});

test('a custom-root symlink replaced between validation and reading cannot establish an outside reader base', async t => {
  if (process.platform === 'win32') return t.skip('Symlink fixture requires host symlink privileges');
  const { roots } = makeFixtureRoots();
  const site = fs.realpathSync(roots.site);
  const safe = path.join(site, 'safe-custom');
  const outside = path.join(path.dirname(site), 'site-other');
  fs.mkdirSync(safe); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(safe, 'notes.txt'), 'INSIDE_CANARY');
  fs.writeFileSync(path.join(outside, 'notes.txt'), 'OUTSIDE_CONTENT_CANARY');
  const alias = path.join(site, 'custom-alias');
  fs.symlinkSync(safe, alias);
  const originalRealpath = fs.realpathSync;
  let aliasResolutions = 0;
  t.mock.method(fs, 'realpathSync', (...args: Parameters<typeof originalRealpath>) => {
    const [input] = args;
    if (String(input) === alias && ++aliasResolutions === 3) {
      fs.rmSync(alias); fs.symlinkSync(outside, alias);
    }
    return originalRealpath(...args);
  });
  const deps = toolDeps({ siteBinding: { dir: site }, resolveRoots: () => ({ ...roots, site, custom: alias }) });
  const handler = handlerFor(buildFsFilesRegistrations(deps, testToolSurfaces()), FS_READ_FILE_TOOL_ID);
  await assert.rejects(() => handler(toolContext({ root: 'custom', path: 'notes.txt' }, FS_READ_FILE_TOOL_ID)));
  assert.ok(aliasResolutions >= 3, 'the fixture must replace the root after its initial containment checks');
});

test("root: 'custom' before an operator has set one is refused with actionable guidance, not a crash", async () => {
  const { roots } = makeFixtureRoots();
  const deps = toolDeps({ resolveRoots: () => ({ ...roots, custom: undefined }) });
  const registrations = buildFsFilesRegistrations(deps, testToolSurfaces());

  await assert.rejects(
    () => handlerFor(registrations, FS_READ_FILE_TOOL_ID)(toolContext({ root: "custom", path: "x.txt" }, FS_READ_FILE_TOOL_ID)),
    /no folder has been set for the 'custom' root/,
  );
});

test("the denylist still fires inside the 'custom' root — an .env file is refused and excluded from listing", async () => {
  const { roots } = makeFixtureRoots();
  const outsideDir = path.join(roots.site, "custom-denylist");
  fs.mkdirSync(outsideDir);
  fs.writeFileSync(path.join(outsideDir, ".env"), "SECRET=1", "utf8");
  fs.writeFileSync(path.join(outsideDir, "readme.md"), "# hi", "utf8");
  const deps = toolDeps({ siteBinding: { dir: roots.site }, resolveRoots: () => ({ ...roots, custom: outsideDir }) });
  const registrations = buildFsFilesRegistrations(deps, testToolSurfaces());

  const listResult = (await handlerFor(registrations, FS_LIST_FILES_TOOL_ID)(
    toolContext({ root: "custom" }, FS_LIST_FILES_TOOL_ID),
  )) as { files: string[] };
  assert.deepEqual(listResult.files, ["readme.md"]);

  await assert.rejects(
    () => handlerFor(registrations, FS_READ_FILE_TOOL_ID)(toolContext({ root: "custom", path: ".env" }, FS_READ_FILE_TOOL_ID)),
    /denied filename pattern/,
  );
});

test("fs_read_file accepts an absolute path outside the site only under a local-full call, deny list included", async t => {
  const { roots } = makeFixtureRoots();
  t.after(() => fs.rmSync(path.dirname(roots.site), { recursive: true, force: true }));
  const outside = path.join(path.dirname(roots.site), "outside-note.txt");
  fs.writeFileSync(outside, "OUTSIDE_NOTE");
  fs.writeFileSync(path.join(path.dirname(roots.site), ".env"), "SECRET=1");
  const deps = (filesystemAccess?: () => "local-full" | "restricted") => toolDeps({ siteBinding: { dir: roots.site }, resolveRoots: () => roots,
    ...(filesystemAccess ? { filesystemAccess } : {}) });
  const localRead = handlerFor(buildFsFilesRegistrations(deps(() => "local-full"), testToolSurfaces()), FS_READ_FILE_TOOL_ID);
  const read = (handler: typeof localRead, filePath: string) => handler(toolContext({ root: "site", path: filePath }, FS_READ_FILE_TOOL_ID));

  const allowed = await read(localRead, outside) as { content: string };
  assert.equal(allowed.content, "OUTSIDE_NOTE");
  await assert.rejects(() => read(localRead, path.join(path.dirname(roots.site), ".env")), /denied filename pattern/);

  const restrictedRead = handlerFor(buildFsFilesRegistrations(deps(), testToolSurfaces()), FS_READ_FILE_TOOL_ID);
  await assert.rejects(() => read(restrictedRead, outside), /must be relative to the root|outside the allowed root/);
});

test("fs_list_files pages a directory exceeding the former 2000-file cap", async () => {
  const { roots } = makeFixtureRoots();
  const dir = path.join(roots.site, "capped");
  fs.mkdirSync(dir);
  try {
    for (let i = 0; i < 2001; i++) fs.writeFileSync(path.join(dir, `${i}.txt`), "fixture");
    const deps = toolDeps({ siteBinding: { dir: roots.site }, resolveRoots: () => roots });
    const handler = handlerFor(buildFsFilesRegistrations(deps, testToolSurfaces()), FS_LIST_FILES_TOOL_ID);
    const result = await handler(toolContext({ root: "site", path: "capped" }, FS_LIST_FILES_TOOL_ID)) as { files: string[]; truncated: boolean; remaining: number; nextCursor: string };
    assert.equal(result.files.length, 100);
    assert.equal(result.truncated, true);
    assert.equal(Object.hasOwn(result, "truncated"), true);
    assert.equal(result.remaining, 1901);
    assert.equal(result.nextCursor, "100");
    const last = await handler(toolContext({ root: "site", path: "capped", cursor: "2000" }, FS_LIST_FILES_TOOL_ID)) as { files: string[]; truncated: boolean };
    assert.deepEqual(last.files, ["999.txt"]);
    assert.equal(last.truncated, false);
  } finally {
    fs.rmSync(path.dirname(roots.site), { recursive: true, force: true });
  }
});

test("fs_list_files bounds crowded root output and pages every entry without losing files", async () => {
  const { roots } = makeFixtureRoots();
  fs.rmSync(path.join(roots.site, "agent-plugins"), { recursive: true });
  try {
    for (let i = 0; i < 237; i++) fs.writeFileSync(path.join(roots.site, `${String(i).padStart(3, "0")}-${"x".repeat(180)}.txt`), "fixture");
    const handler = handlerFor(buildFsFilesRegistrations(toolDeps({ siteBinding: { dir: roots.site }, resolveRoots: () => roots }), testToolSurfaces()), FS_LIST_FILES_TOOL_ID);
    type Listing = { files: string[]; truncated: boolean; remaining?: number; nextCursor?: string; message?: string };
    let page = await handler(toolContext({ root: "site" }, FS_LIST_FILES_TOOL_ID)) as Listing;
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 12000, "tool output must stay below 12KB even with long paths");
    assert.equal(page.truncated, true);
    assert.equal(page.remaining, 237 - page.files.length);
    assert.match(page.message ?? "", /truncated: \d+ more entries.*path.*depth.*cursor/i);
    const files = [...page.files];
    while (page.nextCursor !== undefined) {
      page = await handler(toolContext({ root: "site", cursor: page.nextCursor }, FS_LIST_FILES_TOOL_ID)) as Listing;
      assert.ok(Buffer.byteLength(JSON.stringify(page)) < 12000);
      files.push(...page.files);
      assert.ok(files.length <= 237, "pagination must advance");
    }
    assert.equal(page.truncated, false);
    assert.equal(files.length, 237);
    assert.equal(new Set(files).size, 237);
  } finally {
    fs.rmSync(path.dirname(roots.site), { recursive: true, force: true });
  }
});

test("fs_list_files defaults to navigable directories and preserves a small folder's response", async () => {
  const { roots } = makeFixtureRoots();
  try {
    const handler = handlerFor(buildFsFilesRegistrations(toolDeps({ siteBinding: { dir: roots.site }, resolveRoots: () => roots }), testToolSurfaces()), FS_LIST_FILES_TOOL_ID);
    const root = await handler(toolContext({ root: "site" }, FS_LIST_FILES_TOOL_ID)) as { files: string[] };
    assert.deepEqual(root.files, ["agent-plugins/"]);
    const small = await handler(toolContext({ root: "site", path: "agent-plugins/site-compliance/references" }, FS_LIST_FILES_TOOL_ID));
    assert.deepEqual(small, { root: "site", path: "agent-plugins/site-compliance/references", files: ["checklist.template.md"], truncated: false });
    const recursive = await handler(toolContext({ root: "site", recursive: true }, FS_LIST_FILES_TOOL_ID)) as { files: string[] };
    assert.deepEqual(recursive.files, ["agent-plugins/site-compliance/references/checklist.template.md"]);
    const depth = await handler(toolContext({ root: "site", depth: 2 }, FS_LIST_FILES_TOOL_ID)) as { files: string[] };
    assert.deepEqual(depth.files, ["agent-plugins/site-compliance/"]);
    const override = await handler(toolContext({ root: "site", recursive: true, depth: 1 }, FS_LIST_FILES_TOOL_ID)) as { files: string[] };
    assert.deepEqual(override.files, ["agent-plugins/"]);
  } finally {
    fs.rmSync(path.dirname(roots.site), { recursive: true, force: true });
  }
});

test("fs_list_files refuses an unrecognized root and a traversal path the same way fs_read_file does", async () => {
  const handler = handlerFor(buildFsFilesRegistrations(toolDeps(), testToolSurfaces()), FS_LIST_FILES_TOOL_ID);
  await assert.rejects(() => handler(toolContext({ root: "not-a-real-root" }, FS_LIST_FILES_TOOL_ID)), /is not a recognized root/);
  await assert.rejects(() => handler(toolContext({ root: "site", path: "../../../etc" }, FS_LIST_FILES_TOOL_ID)), /resolves outside the allowed root/);
});

test("without a resolveRoots override, the 'site' root is the bound site directory and 'custom' is unset", async () => {
  const siteDir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-fsfiles-default-roots-"));
  try {
    fs.writeFileSync(path.join(siteDir, "notes.txt"), "hello");
    const deps = toolDeps({ resolveRoots: undefined, siteBinding: { dir: siteDir } });
    const registrations = buildFsFilesRegistrations(deps, testToolSurfaces());
    const listed = await handlerFor(registrations, FS_LIST_FILES_TOOL_ID)(toolContext({ root: "site" }, FS_LIST_FILES_TOOL_ID)) as { files: Array<{ path: string } | string> };
    assert.ok(JSON.stringify(listed.files).includes("notes.txt"));
    await assert.rejects(() => handlerFor(registrations, FS_READ_FILE_TOOL_ID)(toolContext({ root: "custom", path: "x.txt" }, FS_READ_FILE_TOOL_ID)), /no folder has been set for the 'custom' root yet/);
  } finally { fs.rmSync(siteDir, { recursive: true, force: true }); }
});

test("contributeFsFilesTools contributes this domain's registrations and derived risk", () => {
  const contributor = contributeFsFilesTools();
  assert.equal(contributor.domain, "fs-files");
  assert.equal(contributor.build, buildFsFilesRegistrations);
  assert.equal(contributor.risk, fsFilesDerivedRisk);
});

test("the exported raw handler reaches requireCurrentSite before root resolution", async () => {
  const { roots } = makeFixtureRoots();
  const deps = toolDeps({ siteBinding: { dir: roots.site }, resolveRoots: () => { assert.fail('site selector must be refused before root access'); } });
  for (const toolId of [FS_LIST_FILES_TOOL_ID, FS_READ_FILE_TOOL_ID]) {
    const handler = handlerFor(buildFsFilesRegistrations(deps, testToolSurfaces()), toolId);
    await assert.rejects(() => handler(toolContext({ root: 'site', path: 'inside.txt', site: 'another-site' }, toolId)), error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /active site/);
      assert.doesNotMatch(error.message, /OUTSIDE_CANARY_CONTENT|outside-canary.txt/);
      return true;
    });
  }
});


test("a declined prepared write leaves the picked folder unchanged", async t => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-fs-decline-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const site = path.join(base, "site");
  const custom = path.join(base, "picked");
  fs.mkdirSync(site);
  fs.mkdirSync(custom);
  fs.writeFileSync(path.join(custom, "existing.txt"), "original");
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => "declined-write" }, defaultChannel: "mcp-ui" });
  const registrations = buildFsFilesRegistrations(toolDeps({ siteBinding: { dir: site }, resolveRoots: () => ({ repo: site, site, custom }) }), { surfaceExchanges: store });
  const handler = handlerFor(registrations, FS_WRITE_FILES_TOOL_ID);
  const result = await handler({ executionId: "decline", principal: { id: PRINCIPAL_ID }, run: { id: "run" }, input: { files: [{ path: "existing.txt", content: "changed" }, { path: "new.txt", content: "new" }] }, signal: new AbortController().signal }, {
    emitSurface: async () => { store.deliver({ exchangeId: "declined-write", principalId: PRINCIPAL_ID, params: { decision: "cancel" } }, { toolId: FS_WRITE_FILES_TOOL_ID }); },
  }) as { applied: boolean; cancelled: boolean };
  assert.equal(result.applied, false);
  assert.equal(result.cancelled, true);
  assert.equal(fs.readFileSync(path.join(custom, "existing.txt"), "utf8"), "original");
  assert.deepEqual(fs.readdirSync(custom), ["existing.txt"]);
});

test("picked-folder-escapes-root is refused before reading any file", t => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-fs-escape-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const site = path.join(base, "site");
  const custom = path.join(base, "picked");
  fs.mkdirSync(site);
  fs.mkdirSync(custom);
  const deps = toolDeps({ siteBinding: { dir: site }, resolveRoots: () => ({ repo: site, site, custom }) });
  let reads = 0;
  t.mock.method(fs, "readFileSync", () => { reads++; assert.fail("an escaping path must be refused before a read"); });
  for (const filePath of ["../outside.txt", path.join(base, "outside.txt")]) {
    assert.throws(() => preparePickedFolderBatch({ routeDeps: deps, files: [{ path: filePath, content: "changed" }] }), /relative|outside|\.\./i);
  }
  assert.equal(reads, 0);
  assert.deepEqual(fs.readdirSync(custom), []);
});

test("direct picked-folder resolution follows a live workspace selection and refuses a cleared choice", t => {
  const { roots } = makeFixtureRoots();
  t.after(() => fs.rmSync(path.dirname(roots.site), { recursive: true, force: true }));
  fs.mkdirSync(roots.custom);
  const selection = { ...roots, custom: roots.custom as string | undefined };
  const routeDeps: FsFilesToolDeps = {
    workspaceId: "folder-workspace", siteBinding: { dir: roots.site },
    authorize: async () => assert.fail("folder resolution does not authorize a tool call"),
    resolveRoots: () => selection,
  };
  assert.equal(resolvePickedFolder({ routeDeps }), fs.realpathSync(roots.custom));
  selection.custom = undefined;
  assert.throws(() => resolvePickedFolder({ routeDeps }), {
    message: "No folder is picked — ask the person to pick one with the composer's folder button",
  });
});

test("direct picked-folder resolution reads the persisted choice for each workspace and observes clearing", t => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-picked-workspaces-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const site = path.join(base, "site");
  const first = path.join(base, "first");
  const second = path.join(base, "second");
  for (const dir of [site, first, second]) fs.mkdirSync(dir);
  setCustomFsRoot({ workspaceId: "first-workspace", path: first, optional: { siteDir: site } });
  setCustomFsRoot({ workspaceId: "second-workspace", path: second, optional: { siteDir: site } });
  const routeDeps: FsFilesToolDeps = {
    workspaceId: "first-workspace", siteBinding: { dir: site },
    authorize: async () => assert.fail("folder resolution does not authorize a tool call"),
  };

  assert.equal(resolvePickedFolder({ routeDeps }), first);
  routeDeps.workspaceId = "second-workspace";
  assert.equal(resolvePickedFolder({ routeDeps }), second);
  setCustomFsRoot({ workspaceId: "second-workspace", path: null, optional: { siteDir: site } });
  assert.throws(() => resolvePickedFolder({ routeDeps }), {
    name: "FsWriteInputError",
    message: "No folder is picked — ask the person to pick one with the composer's folder button",
  });
  routeDeps.workspaceId = "first-workspace";
  assert.equal(resolvePickedFolder({ routeDeps }), first);
});

test("picked-folder preparation uses the persisted workspace for overwrite detection without writing", t => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-prepare-workspaces-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const site = path.join(base, "site");
  const first = path.join(base, "first");
  const second = path.join(base, "second");
  for (const dir of [site, first, second]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(first, "notes.txt"), "original");
  setCustomFsRoot({ workspaceId: "first-workspace", path: first, optional: { siteDir: site } });
  setCustomFsRoot({ workspaceId: "second-workspace", path: second, optional: { siteDir: site } });
  const routeDeps: FsFilesToolDeps = {
    workspaceId: "first-workspace", siteBinding: { dir: site },
    authorize: async () => assert.fail("batch preparation does not authorize a tool call"),
  };
  const files = [{ path: "notes.txt", content: "approved" }];

  assert.deepEqual(preparePickedFolderBatch({ routeDeps, files }), {
    folder: first, writes: [{ path: "notes.txt", bytes: Buffer.from("approved"), overwrite: true }],
  });
  routeDeps.workspaceId = "second-workspace";
  assert.deepEqual(preparePickedFolderBatch({ routeDeps, files }), {
    folder: second, writes: [{ path: "notes.txt", bytes: Buffer.from("approved"), overwrite: false }],
  });
  setCustomFsRoot({ workspaceId: "second-workspace", path: null, optional: { siteDir: site } });
  assert.throws(() => preparePickedFolderBatch({ routeDeps, files }), {
    name: "ToolInputError",
    message: "No folder is picked — ask the person to pick one with the composer's folder button",
  });
  assert.equal(fs.readFileSync(path.join(first, "notes.txt"), "utf8"), "original");
  assert.deepEqual(fs.readdirSync(second), []);
});
