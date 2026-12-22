import { dispatchMountedAdminError } from "#src/server/__tests__/helpers/mounted-admin-error";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import { assertReporterDiagnostics, recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";
import assert from "node:assert/strict";
import test from "node:test";

import { AgentPluginActivationsBusyError, AgentPluginActivationsUnreadableError, AgentPluginHostIncompatibleError, AgentPluginUpdateError, type AgentPluginSearchCandidate } from "@jini-ai/agent-plugins/lifecycle";
import { AgentPluginInstallError, type AgentPluginInstallErrorCode } from "../../../../../../../features/agent-plugins/lifecycle.js";
import { AgentPluginUploadError } from "@jini-ai/agent-plugins/site/install-upload";
import { bodyParseRefusal, installedAgentPluginRow } from "@jini-ai/cms/admin-http/routes/agent-plugins/install-response";
import { knownInstallRefusal } from "../../install-response.js";
import { agentPluginLifecycleFields } from "@jini-ai/cms/admin-http/http/agent-plugins";

/**
 * @file Pure refusal and row builders behind `AGENT_PLUGIN_INSTALL_ZIP` (`install.ts`). Real error
 * classes, no fakes: each case pins the exact status, `{ code, error }` body, and operator warning.
 */

const UNPACKED = "The .zip is too big once unpacked: at most 4096 files, 16 MiB per file, 64 MiB in all.";
const FALLBACK = "This .zip contains files or links that plugins may not include.";
const installError = (code: AgentPluginInstallErrorCode) => new AgentPluginInstallError({ code, message: `private /host/path ${code}` });
const INCIDENT_COPY = /^Could not install the plugin\. Try again\. \(error (ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4})\)$/;
const INSTALL_STEP = "Install uploaded plugin";

/** The refusal for a fault whose real cause the client must not see: its copy carries the incident
 * reference of the one record that holds the cause. Returns the refusal and that reference. */
function recordedRefusal({ error, cause }: { error: Error; cause: string }) {
  const { reporter, records } = recordingComposedReporter();
  const refusal = knownInstallRefusal({ error }, { reporter });
  assert.ok(refusal, "a recognised install error has a refusal");
  const reference = INCIDENT_COPY.exec(refusal.body.error)?.[1];
  assert.ok(reference, `the refusal copy carries an incident reference: ${refusal.body.error}`);
  assertReporterDiagnostics({ records, operation: INSTALL_STEP, diagnostics: [new RegExp(cause)] });
  assert.equal((records[0]?.[1] as { meta?: { errorId?: string } } | undefined)?.meta?.errorId, reference, "the record holds the reference the client was given");
  assert.ok(!refusal.body.error.includes("/host/path") && !refusal.body.error.includes("/ws/"), "the client copy names no host path");
  return refusal;
}

test("bodyParseRefusal: an over-limit body is the actionable 413", () => {
  assert.deepEqual(bodyParseRefusal({ parseError: { type: "entity.too.large" } }), {
    status: 413, body: { code: "AGENT_PLUGIN_ARCHIVE_TOO_LARGE", error: "The .zip is larger than the 32 MiB limit." },
  });
});

test("bodyParseRefusal: any other parse failure is an unreadable upload", () => {
  assert.deepEqual(bodyParseRefusal({ parseError: new Error("content encoding unsupported") }), {
    status: 400, body: { code: "AGENT_PLUGIN_ARCHIVE_UNREADABLE", error: "The upload could not be read." },
  });
});

test("knownInstallRefusal: an unreadable archive upload is 400 with plain text", () => {
  assert.deepEqual(knownInstallRefusal({ error: new AgentPluginUploadError({ code: "ARCHIVE_UNREADABLE", message: "yauzl: bad central directory" }) })!, {
    status: 400, body: { code: "AGENT_PLUGIN_ARCHIVE_UNREADABLE", error: "This file is not a readable .zip." },
  });
});

test("knownInstallRefusal: a taken plugin id is 409 pointing at Replace", () => {
  assert.deepEqual(knownInstallRefusal({ error: new AgentPluginUploadError({ code: "PLUGIN_ID_TAKEN", message: "taken" }) })!, {
    status: 409, body: { code: "AGENT_PLUGIN_PLUGIN_ID_TAKEN", error: "This plugin ID is already installed. Choose Replace existing version to upgrade it." },
  });
});

test("knownInstallRefusal: other upload refusals are 409 with the upload error's own message", () => {
  assert.deepEqual(knownInstallRefusal({ error: new AgentPluginUploadError({ code: "PLUGIN_BUNDLED", message: "A bundled plugin owns this ID." }) })!, {
    status: 409, body: { code: "AGENT_PLUGIN_PLUGIN_BUNDLED", error: "A bundled plugin owns this ID." },
  });
});

test("knownInstallRefusal: an installer size refusal is 413", () => {
  assert.deepEqual(knownInstallRefusal({ error: installError("ARCHIVE_TOO_LARGE") })!, {
    status: 413, body: { code: "AGENT_PLUGIN_ARCHIVE_TOO_LARGE", error: "The .zip is larger than the 32 MiB limit." },
  });
});

test("knownInstallRefusal: a publish failure is 500 with fixed copy, an incident reference and no host path", () => {
  const refusal = recordedRefusal({ error: installError("PUBLISH_FAILED"), cause: "private /host/path PUBLISH_FAILED" });
  assert.equal(refusal.status, 500);
  assert.equal(refusal.body.code, "AGENT_PLUGIN_PUBLISH_FAILED");
  assert.equal(refusal.warning, undefined);
});

test("knownInstallRefusal: a digest mismatch is 400 asking to retry", () => {
  assert.deepEqual(knownInstallRefusal({ error: installError("DIGEST_MISMATCH") })!, {
    status: 400, body: { code: "AGENT_PLUGIN_DIGEST_MISMATCH", error: "The upload arrived damaged. Try again." },
  });
});

test("knownInstallRefusal: manifest refusals are 400 with their own text", () => {
  assert.deepEqual(
    [knownInstallRefusal({ error: installError("MANIFEST_MISSING") })!.body.error, knownInstallRefusal({ error: installError("MANIFEST_INVALID") })!.body.error],
    ["No plugin.json found. Put plugin.json at the top of the .zip, or inside one folder.", "plugin.json is not a valid Agent Plugin manifest."],
  );
});

test("knownInstallRefusal: every unpacked-size refusal shares one 400 message", () => {
  const codes: AgentPluginInstallErrorCode[] = ["TOO_MANY_ENTRIES", "FILE_TOO_LARGE", "DECOMPRESSION_BOMB", "TOTAL_SIZE_EXCEEDED"];
  assert.deepEqual(codes.map((code) => knownInstallRefusal({ error: installError(code) })!), codes.map((code) => ({ status: 400, body: { code: `AGENT_PLUGIN_${code}`, error: UNPACKED } })));
});

test("knownInstallRefusal: an unsafe entry is 400 with the fallback text", () => {
  assert.deepEqual(knownInstallRefusal({ error: installError("UNSAFE_ENTRY_PATH") })!, {
    status: 400, body: { code: "AGENT_PLUGIN_UNSAFE_ENTRY_PATH", error: FALLBACK },
  });
});

test("knownInstallRefusal: an unreadable activation record is 409 with fixed copy and records the real cause", () => {
  const error = new AgentPluginActivationsUnreadableError({ filePath: "/ws/activations.json", reason: "invalid JSON" });
  const refusal = recordedRefusal({ error, cause: "/ws/activations\\.json" });
  assert.equal(refusal.status, 409);
  assert.equal(refusal.body.code, "AGENT_PLUGIN_ACTIVATIONS_UNREADABLE");
  assert.equal(refusal.warning, refusal.body.error, "the operator warning carries the same incident reference");
});

test("knownInstallRefusal: a held activation lock is 409 busy with fixed copy and records the real cause", () => {
  const error = new AgentPluginActivationsBusyError({ lockPath: "/ws/activations.lock", holder: undefined, lost: false });
  const refusal = recordedRefusal({ error, cause: "/ws/activations\\.lock" });
  assert.equal(refusal.status, 409);
  assert.equal(refusal.body.code, "AGENT_PLUGIN_ACTIVATIONS_BUSY");
  assert.equal(refusal.warning, refusal.body.error, "the operator warning carries the same incident reference");
});

test("mounted install: an unrecognised error is a redacted 500 with no warning", async () => {
  assertAdminResponse({ actual: await dispatchMountedAdminError({ surface: "installation", error: new Error("private /secret/layout") }, { reporter: recordingComposedReporter().reporter }), expected: { status: 500, body: { code: "INTERNAL_ERROR", error: "internal error" } } }, { failure: {"message":"The agent plugin operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"agent plugin operation"} });
});

const candidate: AgentPluginSearchCandidate = {
  pluginId: "note-taker",
  displayName: "Note Taker",
  summary: "Takes notes.",
  version: "1.0.0",
  description: "Longer text.",
  id: "acme/note-taker",
  provides: ["skills"],
  keywords: ["notes"],
  enabled: false,
  skills: [{ name: "note-taker", summary: "Takes notes." }],
  mcpServerIds: ["notes-mcp"],
};

test("installedAgentPluginRow: reports the list row fields and leaves out id and provides", () => {
  assert.deepEqual(installedAgentPluginRow({ candidate }), {
    pluginId: "note-taker", displayName: "Note Taker", summary: "Takes notes.", version: "1.0.0", description: "Longer text.",
    keywords: ["notes"], enabled: false, skills: [{ name: "note-taker", summary: "Takes notes." }], mcpServerIds: ["notes-mcp"],
    // A candidate without lifecycle metadata reports none: no origin, digest or host verdict, empty lists.
    origin: undefined, hostOk: undefined, missingRequires: [], requiredBy: [], archiveDigest: undefined,
  });
});

test("installedAgentPluginRow: omitted display metadata becomes explicit nulls", () => {
  const row = installedAgentPluginRow({ candidate: { pluginId: "bare", keywords: [], enabled: true, skills: [], mcpServerIds: [] } });
  assert.deepEqual(row, { pluginId: "bare", displayName: null, summary: null, version: null, description: null, keywords: [], enabled: true, skills: [], mcpServerIds: [],
    origin: undefined, hostOk: undefined, missingRequires: [], requiredBy: [], archiveDigest: undefined });
});

test("installedAgentPluginRow: a plugin the read model does not list is null", () => {
  assert.equal(installedAgentPluginRow({ candidate: undefined }), null);
});

test("agentPluginLifecycleFields: passes origin, host verdict, requirements, dependents and digest through", () => {
  const digest = "d".repeat(64);
  assert.deepEqual(agentPluginLifecycleFields({ candidate: { ...candidate, origin: "bundled", hostOk: false, missingRequires: ["x:y"], requiredBy: ["consumer needs mail:send"], archiveDigest: digest } }), {
    origin: "bundled", hostOk: false, missingRequires: ["x:y"], requiredBy: ["consumer needs mail:send"], archiveDigest: digest,
  });
});

test("knownInstallRefusal: every update refusal is 409 with the lifecycle owner's code and message", () => {
  for (const code of ["PLUGIN_CHANGED", "PLUGIN_DOWNGRADE_REFUSED", "PLUGIN_BUNDLED", "PLUGIN_UPDATE_PENDING", "PLUGIN_ID_MISMATCH", "PLUGIN_UPDATE_PATH_UNSAFE", "PLUGIN_MCP_PROVISION_FAILED"]) {
    assert.deepEqual(knownInstallRefusal({ error: new AgentPluginUpdateError({ code, message: `Refused: ${code}.` }) })!, { status: 409, body: { code, error: `Refused: ${code}.` } });
  }
});

test("knownInstallRefusal: an incompatible host is 409 PLUGIN_HOST_INCOMPATIBLE", () => {
  const response = knownInstallRefusal({ error: new AgentPluginHostIncompatibleError({ pluginId: "future-only" }) })!;
  assert.equal(response.status, 409);
  assert.equal(response.body.code, "PLUGIN_HOST_INCOMPATIBLE");
  assert.match(response.body.error, /future-only/);
});
