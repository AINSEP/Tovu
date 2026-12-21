import { createContributionRegistry, type ToolContributor, type DerivedToolContributor } from "@jini-ai/core";
import type { AssistantToolRegistryDeps } from "#src/assistant/tool-registrations";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { installFirstPartyToolContributors } from "#src/server/runtime/composition/tool-catalog-manifest";
import type { InstallAttachmentReader } from "@jini-ai/core/contracts/headless/plugin-install-source";
import { resolveHostSignals } from "#src/server/runtime/composition/host-signals";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { ToolInputError, ToolPermissionDeniedError, type SurfaceEmitter, type ToolRegistration } from "@jini-ai/core";

import { PluginInstallError, type PluginInstallInput, type PluginInstallerPort, type PluginInstallPreview } from "@jini-ai/plugins/host/node";
import { buildRegistrations, derivedRisk, type PluginsInstallToolDeps } from "../../install-tool.js";
import { pluginsInstallCatalog as catalog } from "../../plugin-host-copy.js";
import { createNoopTracker } from "@jini-ai/diagnostics/observability";

function installContribution({ readInstallAttachment }: { readInstallAttachment?: InstallAttachmentReader }, _optional: Record<string, never> = {}) {
  const contributions = {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
  };
  installFirstPartyToolContributors({ contributions }, { readInstallAttachment });
  const contributor = contributions.contributors.list({}).find(entry => entry.domain === "plugins-install");
  assert.ok(contributor);
  return contributor;
}

const PRINCIPAL = "principal-1";
const PREVIEW: PluginInstallPreview = {
  id: "faq-blocks", name: "FAQ Blocks", version: "1.2.0", tier: "tier-3", capabilities: ["content.read"], hooks: ["content.entry.beforeSave"],
  hasCode: true, digest: `sha256-${"a".repeat(64)}`, contentTypes: [], conflicts: [],
};

/** In-memory installer: records every call, enforces the digest like `installSitePlugin`. */
function fakeInstaller(options: { previewError?: PluginInstallError; installError?: PluginInstallError } = {}) {
  const previews: PluginInstallInput[] = [];
  const installs: Array<PluginInstallInput & { expectedDigest: string }> = [];
  const port: PluginInstallerPort = {
    preview: async (input) => { previews.push(input); if (options.previewError) throw options.previewError; return PREVIEW; },
    install: async (input) => {
      installs.push(input);
      if (options.installError) throw options.installError;
      if (input.expectedDigest !== PREVIEW.digest) throw new PluginInstallError("PLUGIN_CHANGED_SINCE_PREVIEW", "changed");
      return PREVIEW;
    },
  };
  return { port, previews, installs };
}

function deps(overrides: Partial<PluginsInstallToolDeps> = {}): PluginsInstallToolDeps {
  return {
    workspaceId: "ws-1",
    authorize: async () => ({ allowed: true, reason: "matched" }),
    env: { TOVU_PLUGIN_LOCAL_INSTALL: "1" },
    hostSignals: resolveHostSignals({ env: overrides.env ?? { TOVU_PLUGIN_LOCAL_INSTALL: "1" } }),
    ...overrides,
  };
}

function tool(d: PluginsInstallToolDeps): ToolRegistration {
  const [registration] = buildRegistrations(d);
  assert.ok(registration);
  return registration;
}

const ctx = (input: unknown) => ({ executionId: "e1", principal: { id: PRINCIPAL }, run: { id: "r1" }, input, signal: new AbortController().signal });

/** Runs the tool with a dialog channel available and records anything it tries to show on it.
 *  Owner rule 2026-10-05: only permanent deletes ask first, so an install must never raise a card. */
async function run(d: PluginsInstallToolDeps, input: unknown) {
  const surfaces: unknown[] = [];
  const emitSurface: SurfaceEmitter = async (surface) => { surfaces.push(surface); throw new Error("plugins_install must not raise a confirmation card"); };
  const result = await tool(d).handler(ctx(input), { emitSurface });
  assert.deepEqual(surfaces, [], "no confirmation card");
  return result;
}

const FOLDER = { source: { kind: "folder", path: "/tmp/faq-blocks" } };

test("installs with no confirmation card, through the same installer with the previewed digest, and leaves the plugin off", async () => {
  const installer = fakeInstaller();
  const result = await run(deps({ pluginInstaller: installer.port }), FOLDER);
  assert.deepEqual(installer.previews, [{ sourceDir: "/tmp/faq-blocks", replace: false }]);
  assert.deepEqual(installer.installs, [{ sourceDir: "/tmp/faq-blocks", replace: false, expectedDigest: PREVIEW.digest }]);
  assert.deepEqual(result, {
    installed: true, enabled: false,
    plugin: { id: "faq-blocks", name: "FAQ Blocks", version: "1.2.0", tier: "tier-3" },
    warning: "This plugin runs code with full access to this computer and every site on it.",
    note: "Installed FAQ Blocks 1.2.0. It is OFF in every workspace; turn it on with plugins_set_enabled (family 'site-runtime') if the user wants it on.",
  });
});

test("installs with no dialog channel at all — nothing to approve, so nothing fails closed", async () => {
  const installer = fakeInstaller();
  const result = await tool(deps({ pluginInstaller: installer.port })).handler(ctx({ ...FOLDER, replace: true }), {});
  assert.deepEqual(installer.installs, [{ sourceDir: "/tmp/faq-blocks", replace: true, expectedDigest: PREVIEW.digest }]);
  assert.equal((result as { installed: boolean }).installed, true);
});

test('desktop/dev installs need no environment opt-in, and an injected hosted policy still refuses first', async () => {
  const installer = fakeInstaller();
  const local = await run(deps({ pluginInstaller: installer.port, env: {} }), FOLDER) as { installed: boolean };
  assert.equal(local.installed, true); assert.equal(installer.previews.length, 1);
  const refused = await run(deps({ pluginInstaller: installer.port, env: {}, pluginSourcePolicy: { localInstallEnabled: () => false, confirmEnable: () => true } }), FOLDER) as { installed: boolean };
  assert.equal(refused.installed, false); assert.equal(installer.previews.length, 1, 'injected policy overrides the local environment');
});

test("hosted TOVU_PLUGIN_LOCAL_INSTALL opt-in gates it exactly like the admin route; nothing is inspected", async () => {
  const installer = fakeInstaller();
  const result = await tool(deps({ pluginInstaller: installer.port, env: { NODE_ENV: 'production' } })).handler(ctx(FOLDER), {});
  assert.equal(installer.previews.length, 0);
  assert.deepEqual(result, { installed: false, reason: "PLUGIN_LOCAL_INSTALL_DISABLED", note: "Nothing was installed: local plugin installs are off on this server. The owner has to start Tovu with TOVU_PLUGIN_LOCAL_INSTALL=1 first." });
});

const FORBIDDEN = (error: unknown) => error instanceof ToolPermissionDeniedError && error.message === "principal 'principal-1' is not authorized for 'admin.plugins.enable' (insufficient_permission)";
const deny: PluginsInstallToolDeps["authorize"] = async () => ({ allowed: false, reason: "insufficient_permission" });

test("a missing permission refuses before any package is inspected", async () => {
  const installer = fakeInstaller();
  await assert.rejects(() => tool(deps({ pluginInstaller: installer.port, authorize: deny })).handler(ctx(FOLDER), {}), FORBIDDEN);
  assert.equal(installer.previews.length, 0);
});

test("the permission check asks for admin.plugins.enable on a plugin entity in this workspace for the caller", async () => {
  const asked: unknown[] = [];
  const authorize: PluginsInstallToolDeps["authorize"] = async (request) => { asked.push(request); return { allowed: true, reason: "matched" }; };
  await run(deps({ pluginInstaller: fakeInstaller().port, authorize }), FOLDER);
  assert.deepEqual(asked, [{ principalId: PRINCIPAL, permission: "admin.plugins.enable", workspaceId: "ws-1", entityType: "plugin" }]);
});

test("a missing permission refuses before the input is parsed", async () => {
  await assert.rejects(() => tool(deps({ pluginInstaller: fakeInstaller().port, authorize: deny })).handler(ctx({ source: "not an object" }), {}), FORBIDDEN);
});

test("an enabled site with no installer bound reports installs as off", async () => {
  const result = await run(deps(), FOLDER);
  assert.deepEqual(result, { installed: false, reason: "PLUGIN_LOCAL_INSTALL_DISABLED", note: "Nothing was installed: local plugin installs are off on this server. The owner has to start Tovu with TOVU_PLUGIN_LOCAL_INSTALL=1 first." });
});

test("an injected policy that allows installs wins over a hosted environment", async () => {
  const installer = fakeInstaller();
  const result = await run(deps({ pluginInstaller: installer.port, env: { FLY_APP_NAME: "hosted-site" }, pluginSourcePolicy: { localInstallEnabled: () => true, confirmEnable: () => true } }), FOLDER) as { installed: boolean };
  assert.equal(result.installed, true);
});

test("a relative path is refused as caller input", async () => {
  const installer = fakeInstaller();
  await assert.rejects(() => tool(deps({ pluginInstaller: installer.port })).handler(ctx({ source: { kind: "folder", path: "plugins/x" } }), {}),
    (error: unknown) => error instanceof ToolInputError && /absolute path/.test(error.message));
  assert.equal(installer.previews.length, 0);
});

test("an invalid package is refused at preview, before anything is written", async () => {
  const installer = fakeInstaller({ previewError: new PluginInstallError("PLUGIN_MANIFEST_INVALID", "tovu.plugin.json is missing.") });
  await assert.rejects(() => run(deps({ pluginInstaller: installer.port }), FOLDER),
    (error: unknown) => error instanceof ToolInputError && error.message === "PLUGIN_MANIFEST_INVALID: tovu.plugin.json is missing.");
  assert.equal(installer.installs.length, 0);
});

test("a preview failure that is not an installer refusal propagates unchanged", async () => {
  const boom = new Error("disk unplugged");
  const port: PluginInstallerPort = { preview: async () => { throw boom; }, install: async () => PREVIEW };
  await assert.rejects(() => run(deps({ pluginInstaller: port }), FOLDER), (error: unknown) => error === boom);
});

test("an install failure that is not an installer refusal propagates unchanged", async () => {
  const boom = new Error("disk full");
  const port: PluginInstallerPort = { preview: async () => PREVIEW, install: async () => { throw boom; } };
  await assert.rejects(() => run(deps({ pluginInstaller: port }), FOLDER), (error: unknown) => error === boom);
});

test("an installer refusal other than a changed package has no retry advice", async () => {
  const installer = fakeInstaller({ installError: new PluginInstallError("PLUGIN_BUSY", "Another install is running.") });
  const result = await run(deps({ pluginInstaller: installer.port }), FOLDER);
  assert.deepEqual(result, { installed: false, pluginId: "faq-blocks", reason: "PLUGIN_BUSY", note: "Nothing was installed: Another install is running." });
});

test("an upgrade names the version it replaced", async () => {
  const port: PluginInstallerPort = { preview: async () => PREVIEW, install: async () => ({ ...PREVIEW, upgradeFrom: "1.1.0" }) };
  const result = await run(deps({ pluginInstaller: port }), { ...FOLDER, replace: true }) as { plugin: unknown };
  assert.deepEqual(result.plugin, { id: "faq-blocks", name: "FAQ Blocks", version: "1.2.0", tier: "tier-3", upgradeFrom: "1.1.0" });
});

test("an installer refusal after the preview (package changed in between, busy lock) is a relayable result", async () => {
  const installer = fakeInstaller({ installError: new PluginInstallError("PLUGIN_CHANGED_SINCE_PREVIEW", "Package changed since preview. Review it again.") });
  const result = await run(deps({ pluginInstaller: installer.port }), FOLDER);
  assert.deepEqual(result, { installed: false, pluginId: "faq-blocks", reason: "PLUGIN_CHANGED_SINCE_PREVIEW", note: "Nothing was installed: Package changed since preview. Review it again. Call plugins_install again to install what is there now." });
});

test("a zip source passes the file's bytes as the archive, the admin ZIP route's input shape", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "plugins-install-tool-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const zip = path.join(dir, "faq.zip");
  await writeFile(zip, Buffer.from("PK\u0003\u0004fake"));
  const installer = fakeInstaller();
  await run(deps({ pluginInstaller: installer.port }), { source: { kind: "zip", path: zip } });
  assert.equal(Buffer.from(installer.installs[0]!.archive!).toString("latin1"), "PK\u0003\u0004fake");
  assert.equal(installer.installs[0]!.expectedDigest, PREVIEW.digest);
});

test("description matches the schema: folder and zip sources, replace flag, required source", () => {
  const entry = catalog[0]!;
  const schema = entry.inputSchema as { required: string[]; properties: { source: { properties: { kind: { enum: string[] } } }; replace: unknown } };
  assert.deepEqual(schema.required, ["source"]);
  assert.deepEqual(schema.properties.source.properties.kind.enum, ["folder", "zip"]);
  assert.ok(schema.properties.replace);
  assert.match(entry.description, /local folder or \.zip/);
  // Jini 0.7.4x names the flag on the sectioned Arguments line, with its default and its limit.
  assert.match(entry.description, /\nArguments: [^\n]*optional replace \(boolean, default false; set true to replace an existing disabled version of the same plugin id\)/);
  assert.doesNotMatch(entry.description, /confirm|ASKS THE HUMAN/i);
});


// Live E2E 2026-10-06: the Local CLI prompt names an attachment by its disk path, whose UUIDs are
// not the ref. The model guessed refs from that path and both were refused. The ref's source must
// be named where the model reads the schema.
test("attachmentRef says to get it from chat_list_pending_attachments, never from a path", () => {
  const source = (catalog[0]!.inputSchema as { properties: { source: { properties: { attachmentRef: { description: string } } } } }).properties.source;
  assert.match(source.properties.attachmentRef.description, /chat_list_pending_attachments/);
  assert.match(source.properties.attachmentRef.description, /not .*path/i);
  assert.match(catalog[0]!.description, /chat_list_pending_attachments/);
});

test("attachment ZIP uses the owner-scoped read port and preview digest", async () => {
  const installer = fakeInstaller();
  const reads: unknown[] = [];
  await run(deps({ pluginInstaller: installer.port, readInstallAttachment: async (required, optional) => {
    reads.push({ required, optional });
    return { ok: true, bytes: Buffer.from("attached zip") };
  } }), { source: { kind: "zip", attachmentRef: "attachment:zip12345" } });
  assert.deepEqual(reads, [{ required: { ref: "attachment:zip12345", ownerId: PRINCIPAL, runId: "r1" }, optional: { maxBytes: 32 * 1024 * 1024 } }]);
  assert.equal(Buffer.from(installer.installs[0]!.archive!).toString(), "attached zip");
  assert.equal(installer.installs[0]!.expectedDigest, PREVIEW.digest);
});

const EXACTLY_ONE = "Exactly one of source.path/source.attachmentRef is required.";
const BAD_REF = "source.attachmentRef must be an attachment:<uuid> ZIP reference.";
for (const [label, source, message] of [
  ["neither path nor attachmentRef", { kind: "zip" }, EXACTLY_ONE],
  ["both path and attachmentRef", { kind: "zip", path: "/tmp/a.zip", attachmentRef: "attachment:zip12345" }, EXACTLY_ONE],
  ["a folder attachmentRef", { kind: "folder", attachmentRef: "attachment:zip12345" }, BAD_REF],
  ["a malformed attachmentRef", { kind: "zip", attachmentRef: "../../etc/passwd" }, BAD_REF],
  ["an inaccessible attachment", { kind: "zip", attachmentRef: "attachment:zip12345" }, "Chat ZIP attachment is unavailable or exceeds the 32 MiB upload limit. Use an attachmentRef listed by chat_list_pending_attachments."],
] as const) {
  test(`attachment input refuses ${label} before preview`, async () => {
    const installer = fakeInstaller();
    const d = deps({ pluginInstaller: installer.port, readInstallAttachment: async () => ({ ok: false, refusal: "not-owner" }) });
    await assert.rejects(() => run(d, { source }), (error: unknown) => error instanceof ToolInputError && error.message === message);
    assert.equal(installer.previews.length, 0);
  });
}

test("attachment reading follows permission and site opt-in gates", async () => {
  let reads = 0;
  const readInstallAttachment: NonNullable<PluginsInstallToolDeps["readInstallAttachment"]> = async () => { reads++; return { ok: true, bytes: Buffer.alloc(1) }; };
  const input = { source: { kind: "zip", attachmentRef: "attachment:zip12345" } };
  await run(deps({ env: { NODE_ENV: 'production' }, readInstallAttachment }), input);
  await assert.rejects(() => run(deps({ authorize: deny, readInstallAttachment }), input), FORBIDDEN);
  assert.equal(reads, 0);
});

test("empty content types do not produce an empty warning clause", async () => {
  const port: PluginInstallerPort = { preview: async () => ({ ...PREVIEW, hasCode: false }), install: async () => ({ ...PREVIEW, hasCode: false }) };
  const result = await run(deps({ pluginInstaller: port }), FOLDER) as { warning: string };
  assert.equal(result.warning, "This plugin contains no code.");
});

test("the contributor registers plugins_install in its own domain with its risk map", () => {
  const contributor = installContribution({});
  assert.equal(contributor.domain, "plugins-install");
  assert.equal(contributor.risk, derivedRisk);
});

test("a missing local ZIP is refused with the requested path before installer preview", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "plugins-install-missing-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const archive = path.join(root, "missing.zip");
  const installer = fakeInstaller();

  await assert.rejects(() => run(deps({ pluginInstaller: installer.port }), { source: { kind: "zip", path: archive } }),
    (error: unknown) => error instanceof ToolInputError && error.message === `No readable ZIP at ${archive}.`);
  assert.deepEqual(installer.previews, []);
  assert.deepEqual(installer.installs, []);
});

test("the contributor supplies the owner-scoped attachment reader to its registered installer", async () => {
  const installer = fakeInstaller();
  const archive = Buffer.from("reviewed attachment bytes");
  const calls: unknown[] = [];
  const contributor = installContribution({
    readInstallAttachment: async (input, options) => {
      calls.push({ input, options });
      return { ok: true, bytes: archive };
    },
  });
  const registrations = contributor.build(deps({ pluginInstaller: installer.port }) as never, {} as never);
  const registration = registrations.find(entry => entry.descriptor.id === "plugins_install");
  assert.ok(registration);

  const result = await registration.handler(ctx({ source: { kind: "zip", attachmentRef: "attachment:zip12345" }, replace: true }));
  assert.deepEqual(calls, [{
    input: { ref: "attachment:zip12345", ownerId: "principal-1", runId: "r1" }, options: { maxBytes: 32 * 1024 * 1024 },
  }]);
  assert.deepEqual(installer.previews, [{ archive, replace: true }]);
  assert.deepEqual(installer.installs, [{ archive, replace: true, expectedDigest: PREVIEW.digest }]);
  assert.equal((result as { installed: boolean }).installed, true);
});

test("the catalog installer reads process opt-in and host facts at each call", async t => {
  const key = "TOVU_PLUGIN_LOCAL_INSTALL";
  const previous = process.env[key];
  const previousHost = process.env.FLY_APP_NAME;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
    if (previousHost === undefined) delete process.env.FLY_APP_NAME;
    else process.env.FLY_APP_NAME = previousHost;
  });
  const installer = fakeInstaller();
  const registration = installContribution({}).build(deps({
    pluginInstaller: installer.port, env: undefined,
  }) as never, {} as never).find(entry => entry.descriptor.id === "plugins_install")!;
  // The catalog and registration already exist when deployment facts change.
  process.env.FLY_APP_NAME = "hosted-after-build";
  delete process.env[key];
  assert.deepEqual(await registration.handler(ctx(FOLDER)), {
    installed: false, reason: "PLUGIN_LOCAL_INSTALL_DISABLED",
    note: "Nothing was installed: local plugin installs are off on this server. The owner has to start Tovu with TOVU_PLUGIN_LOCAL_INSTALL=1 first.",
  });
  assert.deepEqual(installer.previews, []);
  process.env[key] = "1";
  const result = await registration.handler(ctx(FOLDER)) as { installed: boolean };
  assert.equal(result.installed, true);
  assert.deepEqual(installer.previews, [{ sourceDir: "/tmp/faq-blocks", replace: false }]);
  assert.deepEqual(installer.installs, [{ sourceDir: "/tmp/faq-blocks", replace: false, expectedDigest: PREVIEW.digest }]);
});

test("successful installs send caller-scoped telemetry after the digest-pinned write", async () => {
  const installer = fakeInstaller();
  const captures: unknown[] = [];
  const tracker = { ...createNoopTracker({}), capture: (...args: unknown[]) => {
    assert.deepEqual(installer.installs, [{ sourceDir: "/tmp/faq-blocks", replace: true, expectedDigest: PREVIEW.digest }]);
    captures.push(args);
  } };

  const result = await run(deps({ pluginInstaller: installer.port, tracker }), { ...FOLDER, replace: true });

  assert.equal((result as { installed: boolean }).installed, true);
  assert.deepEqual(captures, [[
    { name: "plugin_installed", userId: "principal-1" },
    { properties: { pluginId: "faq-blocks", pluginKind: "cms", source: "assistant" } },
  ]]);
});

test("refused installs send failure telemetry without reporting an installed plugin", async () => {
  const installer = fakeInstaller({ installError: new PluginInstallError("PLUGIN_BUSY", "Another install is running.") });
  const captures: unknown[] = [];
  const tracker = { ...createNoopTracker({}), capture: (...args: unknown[]) => { captures.push(args); } };

  const result = await run(deps({ pluginInstaller: installer.port, tracker }), FOLDER);

  assert.deepEqual(result, { installed: false, pluginId: "faq-blocks", reason: "PLUGIN_BUSY", note: "Nothing was installed: Another install is running." });
  assert.deepEqual(installer.installs, [{ sourceDir: "/tmp/faq-blocks", replace: false, expectedDigest: PREVIEW.digest }]);
  assert.deepEqual(captures, [[
    { name: "operation_failed", userId: "principal-1" },
    { properties: { operationKind: "plugin_install", reasonClass: "refused", surface: "assistant", retryable: false } },
  ]]);
});

test("unexpected install failures retain error identity and send internal failure telemetry", async () => {
  const failure = new Error("install storage disconnected");
  const captures: unknown[] = [];
  const tracker = { ...createNoopTracker({}), capture: (...args: unknown[]) => { captures.push(args); } };
  const installer: PluginInstallerPort = {
    preview: async () => PREVIEW,
    install: async (input) => {
      assert.deepEqual(input, { sourceDir: "/tmp/faq-blocks", replace: false, expectedDigest: PREVIEW.digest });
      throw failure;
    },
  };

  await assert.rejects(run(deps({ pluginInstaller: installer, tracker }), FOLDER), error => error === failure);

  assert.deepEqual(captures, [[
    { name: "operation_failed", userId: "principal-1" },
    { properties: { operationKind: "plugin_install", reasonClass: "internal", surface: "assistant", retryable: false } },
  ]]);
});
