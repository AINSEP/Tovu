import { createSitePower } from "./project-ipc.site-lifecycle.ts";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
/**
 * @file Coverage for `sites-mcp-tools.ts` — the tool table the assistant is offered and the
 * handlers behind it.
 *
 * Two groups of load-bearing assertions:
 *
 * 1. **Table-wide invariants**, asserted over the WHOLE table rather than per tool, so a tool added
 *    later is covered by them without anyone remembering to. The one that matters most is that
 *    nothing declares `destructiveHint: true` — `trust.ts:325` refuses such a tool unconditionally,
 *    so a tool that declared it would be silently absent from the assistant with no failing test.
 * 2. **Refusals**, which are where the damage would be. `add_site_pointer` must refuse a folder
 *    that is not already a site and write nothing; `reveal_site_folder` must refuse a path the
 *    app is not tracking and must not reach the file manager at all.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describeSitesMcpTools, runSitesMcpTool } from "./sites-mcp-tools.ts";
import { SITE_ORIGIN, sitesFilePath, readTrackedSites, trackSite, untrackSite } from "./tracked-sites.ts";
import { createTempDirAllocator } from "../../../development/test-support/temp-dir.ts";

const makeTempDir = createTempDirAllocator({ registerCleanup: after });

function tempDir(): string {
  return makeTempDir({ prefix: "tovu-desktop-mcp-tools-" });
}

function siteFixture(name: string = "site"): string {
  const dir = path.join(tempDir(), name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name }));
  fs.writeFileSync(path.join(dir, ".site-meta.json"), JSON.stringify({ siteId: `id-${name}` }));
  return dir;
}

/** A context whose reveal effect is recorded instead of performed — no real Finder window, ever. */
function fakeContext(userDataDir: string = tempDir()) {
  const revealed: string[] = [];
  return {
    revealed,
    context: {
      beforeAddedRows: () => {}, projectsPath: sitesFilePath({ userDataDir }),
      revealPath: async ({ target }: { target: string }) => {
        revealed.push(target);
      },
    },
  };
}

test("no published tool declares destructiveHint at all", () => {
  for (const tool of describeSitesMcpTools()) {
    // `trust.ts:325` refuses `destructiveHint: true` before either allowlist is consulted, so such
    // a tool can never be federated. Asserted as ABSENT rather than `!== true`, because declaring
    // `destructiveHint: false` would be a claim about irreversibility this shell cannot make on
    // behalf of a handler someone adds later.
    assert.equal("destructiveHint" in tool.annotations, false, `${tool.name} declares destructiveHint`);
  }
});

test("every published tool declares an explicit readOnlyHint and a usable schema", () => {
  assert.ok(describeSitesMcpTools().length > 0);
  for (const tool of describeSitesMcpTools()) {
    // Absent hints are the gap `trust.ts` R3 explicitly cannot catch: a tool declaring nothing is
    // admitted as if read-only, with no operator awareness. Every tool here states its answer.
    assert.equal(typeof tool.annotations.readOnlyHint, "boolean", `${tool.name} has no readOnlyHint`);
    // `trust.ts` R4 refuses a tool whose `inputSchema` is not a JSON-Schema object.
    assert.equal(tool.inputSchema.type, "object", `${tool.name} has no object inputSchema`);
    assert.match(tool.name, /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/, `${tool.name} fails trust.ts's name pattern`);
    assert.ok(tool.description.length > 40, `${tool.name}'s description is too thin to act on`);
  }
});

test("describeSitesMcpTools publishes the table without leaking handlers", () => {
  const described = describeSitesMcpTools();
  assert.deepEqual(
    described.map((tool) => tool.name),
    ["list_sites", "add_site_pointer", "reveal_site_folder", "get_page_context", "site_open", "site_power", "page_window_history"],
  );
  for (const tool of described) {
    assert.equal("handler" in tool, false, "a handler function reached the wire payload");
  }
});

test("page_window_history dispatches both directions to the native window port", async () => {
  const { context } = fakeContext();
  const directions: string[] = [];
  const call = (direction: string) => runSitesMcpTool({
    name: "page_window_history", args: { direction },
    context: { ...context, navigatePage: ({ direction: nativeDirection }) => { directions.push(nativeDirection); return true; } },
  });
  assert.deepEqual((await call("back")).structuredContent, { direction: "back", requested: true });
  assert.deepEqual((await call("forward")).structuredContent, { direction: "forward", requested: true });
  assert.equal((await call("reload")).isError, true);
  assert.deepEqual(directions, ["goBack", "goForward"]);
  const unavailable = await runSitesMcpTool({ name: "page_window_history", args: { direction: "back" }, context });
  assert.equal(unavailable.isError, true);
  assert.match(unavailable.content[0]!.text, /Focus a standalone site window/);
});

test("list_sites reports the tracked sites and whether each folder still exists", async () => {
  const { context } = fakeContext();
  const present = siteFixture("live");
  trackSite({ beforeAddedRows: () => {}, projectsPath: context.projectsPath, siteDir: present }, { origin: SITE_ORIGIN.adopted });
  trackSite({ beforeAddedRows: () => {}, projectsPath: context.projectsPath, siteDir: "/gone/missing-site" }, { origin: SITE_ORIGIN.adopted });

  const result = await runSitesMcpTool({ name: "list_sites", args: {}, context });

  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.count, 2);
  const byName = new Map(
    result.structuredContent.sites.map((p: { name: string; present: boolean }) => [p.name, p]) as Array<[string, { name: string; present: boolean }]>
  );
  assert.equal(byName.get("live")!.present, true);
  // A stale row reports `present: false` rather than being hidden: an assistant that silently
  // omitted it could not explain why the operator's site is not listed.
  assert.equal(byName.get("missing-site")!.present, false);
  assert.match(result.content[0]!.text, /missing-site .* \(folder missing\)/);
});

test("list_sites reports a renamed site under the name its card shows, keeping the folder name", async () => {
  const { context } = fakeContext();
  const renamed = siteFixture("old-name");
  const untouched = siteFixture("same-name");
  fs.writeFileSync(path.join(renamed, "config.json"), JSON.stringify({ name: "New Bakery" }));
  for (const siteDir of [renamed, untouched]) {
    trackSite({ beforeAddedRows: () => {}, projectsPath: context.projectsPath, siteDir }, { origin: SITE_ORIGIN.adopted });
  }

  const result = await runSitesMcpTool({ name: "list_sites", args: {}, context });

  const bySiteDir = new Map(
    result.structuredContent.sites.map((site: { siteDir: string }) => [site.siteDir, site]) as Array<[string, { name: string; displayName?: string }]>
  );
  assert.deepEqual([bySiteDir.get(renamed)!.name, bySiteDir.get(renamed)!.displayName], ["old-name", "New Bakery"]);
  assert.equal("displayName" in bySiteDir.get(untouched)!, false, "a site that was never renamed carries no second name");
  assert.match(result.content[0]!.text, /New Bakery — /);
});

test("add_site_pointer tracks a real site as adopted", async () => {
  const { context } = fakeContext();
  const siteDir = siteFixture();

  const result = await runSitesMcpTool({ name: "add_site_pointer", args: { siteDir }, context });

  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.siteDir, siteDir);
  assert.equal(readTrackedSites({ projectsPath: context.projectsPath })[0]!.origin, SITE_ORIGIN.adopted);
});

test("add_site_pointer REFUSES an empty folder, writes no row, and initializes nothing", async () => {
  const { context } = fakeContext();
  const siteDir = path.join(tempDir(), "fresh");
  fs.mkdirSync(siteDir);

  const result = await runSitesMcpTool({ name: "add_site_pointer", args: { siteDir }, context });

  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.code, "SITE_DIR_EMPTY");
  assert.deepEqual(readTrackedSites({ projectsPath: context.projectsPath }), []);
  // The assertion the whole tool exists to satisfy: no `tovu init` ran here.
  assert.deepEqual(fs.readdirSync(siteDir), []);
});

test("add_site_pointer REFUSES an incomplete site and an occupied folder", async () => {
  const { context } = fakeContext();
  const incomplete = path.join(tempDir(), "half");
  fs.mkdirSync(incomplete);
  fs.writeFileSync(path.join(incomplete, "config.json"), "{}");
  const occupied = path.join(tempDir(), "docs");
  fs.mkdirSync(occupied);
  fs.writeFileSync(path.join(occupied, "taxes.pdf"), "x");

  const first = await runSitesMcpTool({ name: "add_site_pointer", args: { siteDir: incomplete }, context });
  const second = await runSitesMcpTool({ name: "add_site_pointer", args: { siteDir: occupied }, context });

  assert.equal(first.structuredContent.code, "SITE_DIR_INCOMPLETE");
  assert.equal(second.structuredContent.code, "SITE_DIR_OCCUPIED");
  assert.deepEqual(readTrackedSites({ projectsPath: context.projectsPath }), []);
  assert.deepEqual(fs.readdirSync(incomplete), ["config.json"]);
  assert.deepEqual(fs.readdirSync(occupied), ["taxes.pdf"]);
});

test("add_site_pointer REFUSES a relative path rather than resolving it somewhere surprising", async () => {
  const { context } = fakeContext();
  const siteDir = siteFixture("relative-target");

  // A model has no idea what the agent daemon's cwd is, so a relative path can only ever be a
  // mistake. Pinned because the fix is one line (`cwd: path.sep`) and its absence would be invisible
  // — the call would succeed on some machines and point at a stranger's folder on others.
  const result = await runSitesMcpTool({ name: "add_site_pointer", args: { siteDir: path.basename(siteDir) }, context });

  assert.equal(result.isError, true);
  assert.deepEqual(readTrackedSites({ projectsPath: context.projectsPath }), []);
});

test("add_site_pointer rejects a missing or non-string siteDir with a correctable message", async () => {
  const { context } = fakeContext();

  for (const args of [{}, { siteDir: "" }, { siteDir: 42 }, { siteDir: null }]) {
    const result = await runSitesMcpTool({ name: "add_site_pointer", args, context });
    assert.equal(result.isError, true, `accepted ${JSON.stringify(args)}`);
    assert.match(result.content[0]!.text, /'siteDir' is required/);
  }
  assert.deepEqual(readTrackedSites({ projectsPath: context.projectsPath }), []);
});

test("a tools/call with no arguments object at all is treated as empty arguments, not a crash", async () => {
  // An MCP client may omit `arguments` entirely; the server forwards it as `undefined`.
  const { context } = fakeContext();

  const result = await runSitesMcpTool({ name: "add_site_pointer", args: undefined, context });

  assert.equal(result.isError, true);
  assert.match(result.content[0]!.text, /'siteDir' is required/);
  assert.deepEqual(readTrackedSites({ projectsPath: context.projectsPath }), []);
});

test("add_site_pointer reports an already-tracked site without claiming it added one", async () => {
  const { context } = fakeContext();
  const siteDir = siteFixture();
  await runSitesMcpTool({ name: "add_site_pointer", args: { siteDir }, context });

  const result = await runSitesMcpTool({ name: "add_site_pointer", args: { siteDir }, context });

  assert.equal(result.structuredContent.alreadyTracked, true);
  assert.match(result.content[0]!.text, /was already in your websites/);
  assert.equal(readTrackedSites({ projectsPath: context.projectsPath }).length, 1);
});

test("add_site_pointer tells the operator when it brings back a website they had removed", async () => {
  const { context } = fakeContext();
  const siteDir = siteFixture();
  trackSite({ beforeAddedRows: () => {}, projectsPath: context.projectsPath, siteDir }, { origin: SITE_ORIGIN.adopted });
  untrackSite({ projectsPath: context.projectsPath, siteDir });

  const result = await runSitesMcpTool({ name: "add_site_pointer", args: { siteDir }, context });

  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.alreadyTracked, false);
  assert.equal(result.structuredContent.alreadyDismissed, true);
  assert.match(result.content[0]!.text, /^Added .* back to your websites\. You had removed this website before/);
  assert.equal(readTrackedSites({ projectsPath: context.projectsPath }).length, 1);
});

test("reveal_site_folder opens a tracked site's folder", async () => {
  const { context, revealed } = fakeContext();
  const siteDir = siteFixture();
  trackSite({ beforeAddedRows: () => {}, projectsPath: context.projectsPath, siteDir }, { origin: SITE_ORIGIN.adopted });

  const result = await runSitesMcpTool({ name: "reveal_site_folder", args: { siteDir }, context });

  assert.equal(result.isError, undefined);
  assert.deepEqual(revealed, [siteDir]);
});

test("reveal_site_folder REFUSES a path the app is not tracking and never reaches the file manager", async () => {
  const { context, revealed } = fakeContext();
  const untracked = siteFixture("not-mine");

  const result = await runSitesMcpTool({ name: "reveal_site_folder", args: { siteDir: untracked }, context });

  assert.equal(result.isError, true);
  assert.match(result.content[0]!.text, /is not one of this app's websites/);
  // The load-bearing half. Without the tracked-row check, `siteDir` is a model-supplied argument to
  // "show this to the operator" — an empty array is the only passing state.
  assert.deepEqual(revealed, []);
});

test("reveal_site_folder refuses a sensitive path a model might invent", async () => {
  const { context, revealed } = fakeContext();

  for (const siteDir of ["/etc", "/Users", "/", path.join(os.homedir(), ".ssh")]) {
    const result = await runSitesMcpTool({ name: "reveal_site_folder", args: { siteDir }, context });
    assert.equal(result.isError, true, `opened ${siteDir}`);
  }
  assert.deepEqual(revealed, []);
});

for (const fault of [new Error("PRIVATE_FILE_MANAGER"), "PRIVATE_FILE_MANAGER"]) {
  test(`reveal_site_folder records a safe tool failure for a thrown ${typeof fault}`, async () => {
    const userDataDir = tempDir();
    const siteDir = siteFixture();
    const id = "ERR-0000-0000-0000-0001";
    const { reporter, reports, entries } = createRecordingReporter({ iso: "2026-11-28T00:00:00Z", ids: [id] });
    const context = {
      projectsPath: sitesFilePath({ userDataDir }), beforeAddedRows: () => {}, reporter,
      revealPath: async () => { throw fault; },
    };
    trackSite({ beforeAddedRows: () => {}, projectsPath: context.projectsPath, siteDir }, { origin: SITE_ORIGIN.adopted });
    const refusal = await runSitesMcpTool({ name: "reveal_site_folder", args: {}, context });
    assert.equal(refusal.isError, true);
    assert.equal(reports.length, 0);

    const result = await runSitesMcpTool({ name: "reveal_site_folder", args: { siteDir }, context });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent?.code, "DESKTOP_TOOL_FAILED");
    assert.equal(result.structuredContent?.errorId, id);
    assert.match(result.content[0]!.text, new RegExp(id));
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_FILE_MANAGER/);
    assert.equal(reports.length, 1);
    assert.equal(reports[0]?.context.incidentId, id);
    assert.ok(JSON.stringify(entries[0]).includes(id));
  });
}

test("an unknown tool name is an error RESULT naming the real tools, not a thrown protocol error", async () => {
  const { context } = fakeContext();

  const result = await runSitesMcpTool({ name: "delete_everything", args: {}, context });

  assert.equal(result.isError, true);
  assert.match(result.content[0]!.text, /Unknown tool 'delete_everything'/);
  assert.match(result.content[0]!.text, /list_sites/);
});

test("site_open uses distinct opaque refs and refuses stale refs and missing folders", async () => {
  const fixture = fakeContext();
  const opened: string[] = [];
  const context = { ...fixture.context, siteRef: ({ siteDir }: { siteDir: string }) => refs.get(siteDir)!,
    readSiteState: () => "stopped" as const,
    openSiteTab: async ({ id }: { id: string }) => { opened.push(id); } };
  const sites = [siteFixture("same"), siteFixture("same"), "/gone/same"];
  const refs = new Map(sites.map((siteDir, index) => [siteDir, "opaque-" + index]));
  for (const siteDir of sites) trackSite({ beforeAddedRows: () => {}, projectsPath: context.projectsPath, siteDir });
  const listed = await runSitesMcpTool({ name: "list_sites", args: {}, context });
  assert.deepEqual(new Set(listed.structuredContent.sites.map((site: { id: string }) => site.id)), new Set(refs.values()));
  assert.match(listed.content[0]!.text, /id opaque-2, stopped, folder missing/);
  const open = (id: string) => runSitesMcpTool({ name: "site_open", args: { id }, context });
  assert.equal((await open("opaque-1")).isError, undefined);
  assert.equal((await open("opaque-2")).isError, true);
  untrackSite({ projectsPath: context.projectsPath, siteDir: sites[0]! });
  assert.equal((await open("opaque-0")).isError, true);
  assert.deepEqual(opened, [sites[1]]);
});

test("site_open guides the caller when Projects is unavailable or the requested view is invalid", async () => {
  const { context: fixture } = fakeContext();
  const siteDir = siteFixture("open-guidance");
  trackSite({ beforeAddedRows: () => {}, projectsPath: fixture.projectsPath, siteDir });
  const context = { ...fixture, siteRef: () => "opaque" };
  const unbound = await runSitesMcpTool({ name: "site_open", args: { id: "opaque" }, context });
  assert.equal(unbound.isError, true);
  assert.match(unbound.content[0]!.text, /Open a Projects window/);

  const invalid = await runSitesMcpTool({ name: "site_open", args: { id: "opaque", view: "settings" },
    context: { ...context, openSiteTab: async () => assert.fail("invalid view reached Projects") } });
  assert.equal(invalid.isError, true);
  assert.match(invalid.content[0]!.text, /Choose the admin or site view/);
});

test("a self-stop leaves an operation receipt after the requesting connection goes away", async () => {
  const fixture = fakeContext();
  const siteDir = siteFixture("live");
  trackSite({ beforeAddedRows: () => {}, projectsPath: fixture.context.projectsPath, siteDir });
  let status: "running" | "stopped" = "running";
  let release!: () => void;
  const drain = new Promise<void>(resolve => { release = resolve; });
  const power = createSitePower({
    serializer: { run: ({ fn }) => fn() }, read: () => ({ status }),
    stop: async () => { await drain; status = "stopped"; }, start: async () => assert.fail("unexpected start"),
  });
  let pending: Promise<unknown> | undefined;
  const context = { ...fixture.context, siteRef: () => "opaque", powerReceipt: power.receipt,
    powerSite: (...input: Parameters<typeof power.act>) => (pending = power.act(...input)) };
  const args = { id: "opaque", operationId: "self-stop", action: "stop", expectedState: "running" };
  const submitted = await runSitesMcpTool({ name: "site_power", args, context });
  assert.equal(submitted.structuredContent.receipt.outcome, "pending");
  release();
  await pending;
  const reconciled = await runSitesMcpTool({ name: "get_page_context", args: { id: args.id, operationId: args.operationId }, context });
  assert.deepEqual(reconciled.structuredContent.receipt,
    { operationId: "self-stop", action: "stop", outcome: "completed", observedState: "stopped" });
});

test("desktop get_page_context returns the admitted screen supplied by main", async () => {
  const { context } = fakeContext();
  const screen = { windowId: 3, surface: "admin", id: "opaque", lifecycle: "running", route: "/admin/posts" };
  const result = await runSitesMcpTool({ name: "get_page_context", args: {}, context: { ...context, readScreen: () => screen } });
  assert.deepEqual(result.structuredContent, screen);
});

test("site_power refuses malformed requests before calling the host", async () => {
  const { context: fixture } = fakeContext();
  const siteDir = siteFixture("power-validation");
  trackSite({ beforeAddedRows: () => {}, projectsPath: fixture.projectsPath, siteDir });
  const context = { ...fixture, siteRef: () => "opaque", powerSite: async () => assert.fail("invalid action reached main") };
  const request = { id: "opaque", operationId: "start-one", action: "start", expectedState: "stopped" };
  for (const [overrides, guidance] of [
    [{ id: "" }, /opaque id from list_sites/],
    [{ action: "sleep" }, /Choose start, stop or restart/],
    [{ expectedState: undefined }, /current lifecycle state/],
    [{ operationId: "not valid" }, /Use an operation id/],
  ] as const) {
    const result = await runSitesMcpTool({ name: "site_power", args: { ...request, ...overrides }, context });
    assert.equal(result.isError, true);
    assert.match(result.content[0]!.text, guidance);
  }
});

test("site_power reports an unrecorded action and context reports its unknown receipt", async () => {
  const { context: fixture } = fakeContext();
  const siteDir = siteFixture("power-receipt");
  trackSite({ beforeAddedRows: () => {}, projectsPath: fixture.projectsPath, siteDir });
  const args = { id: "opaque", operationId: "not-recorded", action: "stop", expectedState: "running" };
  const context = { ...fixture, siteRef: () => "opaque" };
  const unbound = await runSitesMcpTool({ name: "site_power", args, context });
  assert.equal(unbound.isError, true);
  assert.match(unbound.content[0]!.text, /owning desktop app/);

  const unrecorded = await runSitesMcpTool({ name: "site_power", args, context: { ...context, powerSite: async () => {} } });
  assert.equal(unrecorded.isError, true);
  assert.match(unrecorded.content[0]!.text, /Desktop did not record the power action/);

  const receipt = await runSitesMcpTool({ name: "get_page_context", args: { id: args.id, operationId: args.operationId }, context });
  assert.deepEqual(receipt.structuredContent, { surface: "unavailable", receipt: { operationId: args.operationId, outcome: "unknown" } });
});

test("site_power records an unexpected asynchronous host failure", async () => {
  const { context: fixture } = fakeContext();
  const siteDir = siteFixture("power-failure");
  trackSite({ beforeAddedRows: () => {}, projectsPath: fixture.projectsPath, siteDir });
  const errorId = "ERR-0000-0000-0000-0001";
  const { reporter, reports } = createRecordingReporter({ iso: "2026-11-28T00:00:00Z", ids: [errorId] });
  const args = { id: "opaque", operationId: "failed-start", action: "start", expectedState: "stopped" };
  const receipt = { operationId: args.operationId, action: "start", outcome: "pending" } as const;
  const context = { ...fixture, siteRef: () => "opaque", reporter, powerReceipt: () => receipt,
    powerSite: async () => { throw new Error("PRIVATE_HOST_FAILURE"); } };

  const submitted = await runSitesMcpTool({ name: "site_power", args, context });
  assert.deepEqual(submitted.structuredContent.receipt, receipt);
  assert.doesNotMatch(JSON.stringify(submitted), /PRIVATE_HOST_FAILURE/);
  assert.equal(reports.length, 1);
  assert.equal(reports[0]?.context.operation, "desktop.site-power");
  assert.equal(reports[0]?.context.incidentId, errorId);
});

test("unexpected desktop context errors include tool-specific guidance and a reference", async () => {
  const { context: fixture } = fakeContext();
  const errorId = "ERR-0000-0000-0000-0001";
  const { reporter, reports } = createRecordingReporter({ iso: "2026-11-28T00:00:00Z", ids: [errorId] });
  const readScreen = () => { throw new TypeError("PRIVATE_SCREEN_STATE"); };
  const result = await runSitesMcpTool({ name: "get_page_context", args: {}, context: { ...fixture, reporter, readScreen } });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.errorId, errorId);
  assert.match(result.content[0]!.text, /Focus a Tovu window/);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_SCREEN_STATE/);
  assert.equal(reports[0]?.context.incidentId, errorId);
});
