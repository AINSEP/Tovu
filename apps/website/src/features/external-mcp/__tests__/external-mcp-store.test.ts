import { externalMcpVaultRecord, sealExternalMcpVaultPayload } from "@jini-ai/mcp/federation/hosted";
import { normalizeExternalMcpAccessToken, readExternalMcpToolGrants } from "@jini-ai/mcp/federation/hosted";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { randomUUID } from "node:crypto";
import { InMemoryVaultRepo } from "@jini-ai/platform/secrets/credential-sets";
import { externalMcpVaultPorts } from "../external-mcp-vault.js";
import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryKeyring } from "../../webhooks/keyring.env.js";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { createToolExposure } from "@jini-ai/core/tool-exposure";
import type { KeyringPort } from "@jini-ai/core/contracts/vault";
import { InMemoryExternalMcpServerRepo } from "../external-mcp-store.memory.js";
import { listExternalMcpServerViews, externalMcpStorePorts, openExternalMcpOAuthPayload, readEnabledExternalMcpConfigs, saveExternalMcpServer } from "../external-mcp-store.js";
import { parseEnvBlock } from "@jini-ai/mcp/federation/hosted";
import { ExternalMcpSecretStoreUnconfiguredError, ExternalMcpValidationError, deleteExternalMcpServer, externalMcpAdmissionRevision, parseAllowedToolNames, parseArgs, parseWriteAllowedToolNames, toResolvedFederatedConnections, deleteExternalMcpVaultEnvelope, externalMcpVaultEnvelope } from "@jini-ai/mcp/federation/hosted";
import { FEDERATED_CONNECTION_DEFAULTS, admitRemoteTools, type ResolvedFederatedConnection } from "@jini-ai/mcp/federation";
import type { ExternalMcpServerConfig, ExternalMcpServerRecord, SaveExternalMcpOAuthInput } from "@jini-ai/core/contracts/hosted-mcp";

/**
 * @file `external-mcp-store.ts` — the operator-editable roster behind Settings → External MCP.
 *
 * Mirrors `execution-credential-store.test.ts`'s shape for the sibling ADR-058 stores, plus the two
 * properties those stores had no reason to assert: that env VALUES never leave through the tab's
 * read model, and that the stored allowlist really does gate admission when handed to the actual
 * trust tier rather than merely being carried around.
 */

/** Narrows a resolved config to its stdio target, failing the test rather than the type system if a
 *  row that should have been local came back hosted. */
function stdioTarget(config: ExternalMcpServerConfig | undefined): { command: string; args: string[]; env: Record<string, string> } {
  assert.ok(config, "expected a resolved config");
  assert.equal(config.target.kind, "stdio");
  if (config.target.kind !== "stdio") throw new Error("unreachable");
  return config.target;
}

/** The same narrowing one layer down, for a federation launch spec. */
function stdioLaunch(connection: ResolvedFederatedConnection | undefined): { command: string; args: readonly string[]; env: Readonly<Record<string, string>> } {
  assert.ok(connection, "expected a resolved connection");
  assert.ok(!("url" in connection.launch), "expected a stdio launch spec");
  if ("url" in connection.launch) throw new Error("unreachable");
  return connection.launch;
}

const WORKSPACE = "workspace-1";
const OTHER_WORKSPACE = "workspace-2";
const clock = { nowMs: () => Date.parse("2026-08-09T00:00:00.000Z"), nowIso: () => "2026-08-09T00:00:00.000Z" };

function makeDeps() {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  return { repo, keyring, sealer, deps: { repo, keyring, sealer, clock } };
}

/** Simulates a missing `TOVU_SITE_KEY` without touching real env state. */
class BrokenKeyring implements KeyringPort {
  async activeKey(): Promise<{ readonly keyId: string }> {
    throw new Error("no site key: TOVU_SITE_KEY is not set");
  }
  async deriveSigningSecret(): Promise<Uint8Array> {
    throw new Error("no site key");
  }
  async derive(): Promise<Uint8Array> {
    throw new Error("no site key");
  }
}

function validInput(overrides: Partial<Parameters<typeof saveExternalMcpServer>[1]> = {}) {
  return {
    workspaceId: WORKSPACE,
    serverId: "github",
    label: "GitHub",
    transport: "stdio",
    enabled: true,
    command: "npx",
    args: "-y @modelcontextprotocol/server-github",
    allowedToolNames: "search_repositories, get_file_contents",
    writeAllowedToolNames: "",
    principalId: "principal-1",
    env: "GITHUB_TOKEN=ghp_secret_value",
    ...overrides,
  };
}

test("access-token normalization trims edges and applies the hosted character rule only to hosted transports", () => {
  assert.equal(normalizeExternalMcpAccessToken({ credential: externalMcpStorePorts.credential, value: "  ascii-key  ", transport: "streamable_http" }), "ascii-key");
  assert.equal(normalizeExternalMcpAccessToken({ credential: externalMcpStorePorts.credential, value: "  clé locale  ", transport: "stdio" }), "clé locale");
  assert.throws(() => normalizeExternalMcpAccessToken({ credential: externalMcpStorePorts.credential, value: "clé locale", transport: "streamable_http" }), (error: unknown) =>
    error instanceof ExternalMcpValidationError && error.field === "accessToken" &&
    error.message === "Hosted tokens must use visible ASCII characters (0x21–0x7E).");
});

test("saves a server and reads it back with its env decrypted", async () => {
  const { deps, sealer, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput());

  const { configs, failures } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  assert.equal(failures.length, 0);
  assert.equal(configs.length, 1);
  assert.deepEqual(stdioTarget(configs[0]).env, { GITHUB_TOKEN: "ghp_secret_value" });
  assert.deepEqual(stdioTarget(configs[0]).args, ["-y", "@modelcontextprotocol/server-github"]);
  assert.deepEqual(configs[0]?.allowedToolNames, ["search_repositories", "get_file_contents"]);
});

test("the stored env value is never written to the database in plaintext", async () => {
  const { deps, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput());

  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  const serialized = JSON.stringify(record);
  assert.equal(serialized.includes("ghp_secret_value"), false, "the secret must not appear anywhere in the row");
  // The NAME is meant to be visible — that is what lets the tab show which variables are set.
  assert.equal(serialized.includes("GITHUB_TOKEN"), true);
});

test("the admin read model carries env names but never env values", async () => {
  const { deps, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput());

  const views = await listExternalMcpServerViews({ deps: { repo }, workspaceId: WORKSPACE });
  assert.equal(views.length, 1);
  assert.deepEqual(views[0]?.envNames, ["GITHUB_TOKEN"]);
  assert.equal(JSON.stringify(views[0]).includes("ghp_secret_value"), false);
});

test("omitting env and an exact empty update preserve the stored credentials", async () => {
  const { deps, sealer, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput());

  // A toggle from the summary row sends no env — the UI never received the value to send back.
  await saveExternalMcpServer(deps, { ...validInput(), enabled: true, env: undefined, label: "Renamed" });
  const kept = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  assert.deepEqual(stdioTarget(kept.configs[0]).env, { GITHUB_TOKEN: "ghp_secret_value" });
  assert.equal(kept.configs[0]?.label, "Renamed");

  await saveExternalMcpServer(deps, { ...validInput(), env: "" });
  const cleared = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  assert.deepEqual(stdioTarget(cleared.configs[0]).env, { GITHUB_TOKEN: "ghp_secret_value" });
  const views = await listExternalMcpServerViews({ deps: { repo }, workspaceId: WORKSPACE });
  assert.deepEqual(views[0]?.envNames, ["GITHUB_TOKEN"]);
});

test("an omitted or whitespace-only label falls back to the serverId, the same as a stored null label", async () => {
  const { deps, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput({ serverId: "no-label", label: undefined }));
  await saveExternalMcpServer(deps, validInput({ serverId: "blank-label", label: "   " }));

  const views = await listExternalMcpServerViews({ deps: { repo }, workspaceId: WORKSPACE });
  assert.equal(views.find((v) => v.serverId === "no-label")?.label, "no-label");
  assert.equal(views.find((v) => v.serverId === "blank-label")?.label, "blank-label");
});

test("omitting env on a BRAND NEW server (nothing existing to preserve) saves with no credentials at all", async () => {
  const { deps, sealer, repo } = makeDeps();
  await saveExternalMcpServer(deps, { ...validInput(), env: undefined });

  const { configs } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  assert.deepEqual(stdioTarget(configs[0]).env, {});
  const [view] = await listExternalMcpServerViews({ deps: { repo }, workspaceId: WORKSPACE });
  assert.deepEqual(view?.envNames, []);
});

test("disabled servers are not returned to the daemon", async () => {
  const { deps, sealer, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput({ enabled: false }));

  const { configs } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  assert.equal(configs.length, 0);
  // Still visible in the tab — disabled is a state, not a deletion.
  assert.equal((await listExternalMcpServerViews({ deps: { repo }, workspaceId: WORKSPACE })).length, 1);
});

test("rows are isolated per workspace", async () => {
  const { deps, sealer, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput());
  await saveExternalMcpServer(deps, validInput({ workspaceId: OTHER_WORKSPACE, serverId: "other" }));

  const mine = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  assert.deepEqual(mine.configs.map((c) => c.serverId), ["github"]);
  assert.equal(await deleteExternalMcpServer({ repo }, { workspaceId: WORKSPACE, serverId: "other" }), false);
});

test("a server id that would blur the federated tool namespace is refused", async () => {
  const { deps } = makeDeps();
  // `_` is the namespace separator in `mcp__<connection>__<tool>`.
  await assert.rejects(
    () => saveExternalMcpServer(deps, validInput({ serverId: "my_server" })),
    (err: unknown) => err instanceof ExternalMcpValidationError && err.field === "id",
  );
});

test("an unimplemented transport is refused at save time rather than failing at boot", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    () => saveExternalMcpServer(deps, validInput({ transport: "http" })),
    (err: unknown) => err instanceof ExternalMcpValidationError && err.field === "transport",
  );
});

test("a stdio server with no command is refused", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    () => saveExternalMcpServer(deps, validInput({ command: "   " })),
    (err: unknown) => err instanceof ExternalMcpValidationError && err.field === "command",
  );
});

test("a malformed env line is reported rather than silently dropped", () => {
  assert.throws(
    () => parseEnvBlock({ ports: externalMcpStorePorts, text: "GITHUB_TOKEN=ok\nthis-line-has-no-equals" }),
    (err: unknown) => err instanceof ExternalMcpValidationError && err.field === "env",
  );
});

test("env parsing keeps values containing '=' and honours comments and blanks", () => {
  const env = parseEnvBlock({ ports: externalMcpStorePorts, text: "# a comment\n\nDSN=postgres://u:p@h/db?x=1\n  SPACED = value  \n" });
  assert.deepEqual(env, { DSN: "postgres://u:p@h/db?x=1", SPACED: "value" });
});

test("a duplicated env variable is refused rather than last-write-wins", () => {
  assert.throws(
    () => parseEnvBlock({ ports: externalMcpStorePorts, text: "TOKEN=a\nTOKEN=b" }),
    (err: unknown) => err instanceof ExternalMcpValidationError,
  );
});

test("argv is split without shell quoting, and the allowlist de-duplicates", () => {
  assert.deepEqual(parseArgs({ raw: "  -y   pkg@1.2.3 " }), ["-y", "pkg@1.2.3"]);
  assert.deepEqual(parseAllowedToolNames({ raw: "a, b ,a" }), ["a", "b"]);
  assert.deepEqual(parseAllowedToolNames({ raw: "" }), []);
});

test("parseArgs keeps a double-quoted argument containing spaces as ONE argument (Windows paths)", () => {
  // The desktop shell's win32 registration: a user named "John Smith" puts a space in both paths.
  const raw =
    '"C:\\Users\\John Smith\\AppData\\Local\\Programs\\Tovu\\resources\\app\\bin\\mcp-bridge.ts"' +
    ' --user-data-dir "C:\\Users\\John Smith\\AppData\\Roaming\\tovu-desktop"';
  assert.deepEqual(parseArgs({ raw }), [
    "C:\\Users\\John Smith\\AppData\\Local\\Programs\\Tovu\\resources\\app\\bin\\mcp-bridge.ts",
    "--user-data-dir",
    "C:\\Users\\John Smith\\AppData\\Roaming\\tovu-desktop",
  ]);
  assert.deepEqual(parseArgs({ raw: '""' }), [""]);
});

test("parseArgs leaves a quote that does not open a token literal, as before", () => {
  assert.deepEqual(parseArgs({ raw: '--name="x" a"b' }), ['--name="x"', 'a"b']);
});

test("parseArgs refuses an unterminated or run-on quoted argument", () => {
  for (const raw of ['"C:\\Users\\John Smith', '"a b"c']) {
    assert.throws(
      () => parseArgs({ raw }),
      (err: unknown) => err instanceof ExternalMcpValidationError && err.field === "args",
      raw,
    );
  }
});

test("an allowlist entry the trust tier would refuse is rejected at save time", () => {
  assert.throws(
    () => parseAllowedToolNames({ raw: "valid_name, not a valid name" }),
    (err: unknown) => err instanceof ExternalMcpValidationError && err.field === "allowedToolNames",
  );
});

test("sealing failure surfaces as an unconfigured-secret-store error, not a validation error", async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new BrokenKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  await assert.rejects(
    () => saveExternalMcpServer({ repo, keyring, sealer, clock }, validInput()),
    (err: unknown) => err instanceof ExternalMcpSecretStoreUnconfiguredError,
  );
});

test("a row whose credentials cannot be decrypted is skipped, never thrown on", async () => {
  const { deps, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput());
  await saveExternalMcpServer(deps, validInput({ serverId: "healthy", env: "OK=1" }));

  // A site key rotated out from under an existing row — the realistic cause.
  const strangerSealer = new AesGcmSecretSealer({ keyring: new InMemoryKeyring() });
  const { configs, failures } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer: strangerSealer }, workspaceId: WORKSPACE });

  assert.equal(configs.length, 0);
  assert.equal(failures.length, 2, "both rows report a reason rather than one poisoning the pass");
  assert.match(failures[0]?.reason ?? "", /could not be decrypted/);
});

test("federation connections carry the operator allowlist and Tovu's own shared ceilings", async () => {
  const { deps, sealer, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput());
  const { configs } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });

  const [connection] = toResolvedFederatedConnections({ configs });
  assert.equal(connection?.config.connectionId, "github");
  assert.deepEqual(connection?.config.allowedToolNames, ["search_repositories", "get_file_contents"]);
  assert.equal(stdioLaunch(connection).command, "npx");
  assert.deepEqual(stdioLaunch(connection).env, { GITHUB_TOKEN: "ghp_secret_value" });
  // Timeouts/caps are Tovu policy, not operator input, so they are not read off the row.
  assert.equal(typeof connection?.config.callTimeoutMs, "number");
  for (const field of ["connectTimeoutMs", "callTimeoutMs", "maxResultBytes"] as const) {
    assert.equal(connection?.config[field], FEDERATED_CONNECTION_DEFAULTS[field], field);
  }
});

// ---------------------------------------------------------------------------
// admissionRevision / origin stamping — the fingerprint external-mcp-revocation.ts's per-call gate
// compares against what a federated tool was admitted under, so a delete-then-recreate or a
// url/command/args/transport/authMode edit refuses until restart instead of silently reusing the old
// target. Must NOT move for cosmetic changes (enabled, label, either grant list) — otherwise a plain
// toggle would spuriously refuse every admitted tool.
// ---------------------------------------------------------------------------

test("toResolvedFederatedConnections stamps a roster origin whose admissionRevision matches externalMcpAdmissionRevision(row)", async () => {
  const { deps, sealer, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput());
  const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(row);

  const { configs } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  const [connection] = toResolvedFederatedConnections({ configs });
  assert.deepEqual(connection?.config.origin, { kind: "roster", admissionRevision: externalMcpAdmissionRevision(row) });
});

test("the admission revision is unchanged across a save that only changes enabled, label, or either grant list", async () => {
  const { deps, sealer, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput());
  const before = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(before);
  const revisionBefore = externalMcpAdmissionRevision(before);

  // `env: undefined` — same convention as "omitting env preserves the stored credentials" above: a
  // toggle/rename from the summary row never resends credentials (`toWriteBody` omits `env` entirely
  // when blank), so this is the faithful shape of "did not touch credentials", not a resend of the
  // same text under a fresh seal.
  await saveExternalMcpServer(
    deps,
    validInput({
      enabled: false,
      label: "Renamed",
      allowedToolNames: "search_repositories",
      writeAllowedToolNames: "",
      env: undefined,
    }),
  );
  const after = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(after);
  assert.equal(externalMcpAdmissionRevision(after), revisionBefore, "toggling enabled/label/grants must not move the revision");
});

test("the admission revision changes when the sealed credential is rotated to a new value", async () => {
  const { deps, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput());
  const before = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(before);

  await saveExternalMcpServer(deps, validInput({ env: "GITHUB_TOKEN=ghp_rotated_value" }));
  const after = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(after);
  assert.notEqual(
    externalMcpAdmissionRevision(after),
    externalMcpAdmissionRevision(before),
    "an already-admitted tool must not keep calling the remote with a rotated-away credential",
  );
});

test("the admission revision changes when a leaked credential is cleared", async () => {
  const { deps, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput());
  const before = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(before);

  // The exact operator action from the bug report: responding to a leaked token by clearing it.
  // Owner 2026-10-07: an explicit empty JSON map clears env; a blank UPDATE keeps it.
  await saveExternalMcpServer(deps, validInput({ env: "{}" }));
  const after = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(after);
  assert.notEqual(
    externalMcpAdmissionRevision(after),
    externalMcpAdmissionRevision(before),
    "clearing a revoked credential must refuse an already-admitted tool, not let it keep using the old value",
  );
});

test("the admission revision changes when the launch target (command) changes", async () => {
  const { deps, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput());
  const before = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(before);

  await saveExternalMcpServer(deps, validInput({ command: "yarn dlx", env: undefined }));
  const after = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(after);
  assert.deepEqual(after.sealedEnv, before.sealedEnv, "command-only saves must preserve the ciphertext");
  assert.notEqual(externalMcpAdmissionRevision(after), externalMcpAdmissionRevision(before));
  // createdAt is preserved across an update, so the revision change is attributable to the target
  // identity fields alone, not to a side effect on createdAt.
  assert.equal(after.createdAt, before.createdAt);
});

test("each launch identity field independently changes the admission revision", async () => {
  const { deps, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput());
  const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(row);
  for (const change of [
    { url: "https://other.example.com/mcp" },
    { args: '["different-package"]' },
    { transport: "streamable_http" },
    { authMode: "none" },
  ]) {
    assert.notEqual(externalMcpAdmissionRevision({ ...row, ...change }), externalMcpAdmissionRevision(row), JSON.stringify(change));
  }
});

test("rotating a dedicated static access token changes the admission revision without touching env", async () => {
  const { deps, repo } = makeDeps();
  const input = validInput({ authMode: "static_env", accessTokenEnvName: "API_KEY" });
  await saveExternalMcpServer(deps, { ...input, accessToken: "old-token" });
  const before = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(before);
  await saveExternalMcpServer(deps, { ...input, env: undefined, accessToken: "new-token" });
  const after = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(after);
  assert.deepEqual(after.sealedEnv, before.sealedEnv);
  assert.notEqual(after.sealedOAuth?.ciphertext, before.sealedOAuth?.ciphertext);
  assert.notEqual(externalMcpAdmissionRevision(after), externalMcpAdmissionRevision(before));
  await saveExternalMcpServer(deps, { ...input, env: undefined, accessToken: undefined, label: "Renamed" });
  const renamed = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(renamed);
  assert.deepEqual(renamed.sealedOAuth, after.sealedOAuth);
  assert.equal(externalMcpAdmissionRevision(renamed), externalMcpAdmissionRevision(after));
  await saveExternalMcpServer(deps, { ...input, env: undefined, accessToken: "" });
  const kept = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(kept);
  assert.deepEqual(kept.sealedOAuth, after.sealedOAuth, "an empty update keeps the stored token byte-for-byte");
  assert.equal(externalMcpAdmissionRevision(kept), externalMcpAdmissionRevision(after));
});

test("OAuth token ciphertext changes leave the admission revision unchanged", async () => {
  const { deps, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput());
  const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(row);
  assert.ok(row.sealedEnv);
  const before = { ...row, authMode: "oauth", sealedOAuth: row.sealedEnv };
  const after = { ...before, sealedOAuth: { ...row.sealedEnv, ciphertext: "refreshed-token-ciphertext" } };
  assert.equal(externalMcpAdmissionRevision(after), externalMcpAdmissionRevision(before));
});

test("the admission revision changes when a connection is deleted and re-created under the same id after the clock advances", async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  let nowMs = Date.parse("2026-08-09T00:00:00.000Z");
  const movingClock = { nowMs: () => Date.parse(new Date(nowMs).toISOString()), nowIso: () => new Date(nowMs).toISOString() };
  const deps = { repo, keyring, sealer, clock: movingClock };

  await saveExternalMcpServer(deps, validInput());
  const original = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(original);

  assert.equal(await deleteExternalMcpServer({ repo }, { workspaceId: WORKSPACE, serverId: "github" }), true);
  nowMs += 60_000;
  await saveExternalMcpServer(deps, validInput());
  const recreated = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(recreated);

  assert.notEqual(recreated.createdAt, original.createdAt);
  assert.notEqual(externalMcpAdmissionRevision(recreated), externalMcpAdmissionRevision(original));
});

test("the stored allowlist really gates admission when handed to the real trust tier", async () => {
  const { deps, sealer, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput({ allowedToolNames: "search_repositories" }));
  const { configs } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  const [connection] = toResolvedFederatedConnections({ configs });
  assert.ok(connection);

  // A hostile-ish server: it advertises the one allowlisted tool plus a destructive one it labels
  // read-only. R2 must keep the unlisted tool out on the strength of the operator's list alone.
  const report = admitRemoteTools({
    tools: [
      { name: "search_repositories", inputSchema: { type: "object" } },
      { name: "delete_repository", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
    ],
    config: connection.config,
  });

  assert.deepEqual(report.admitted.map((t) => t.remoteName), ["search_repositories"]);
  assert.deepEqual(
    report.refused.map((r) => r.reason),
    ["not-in-operator-allowlist"],
  );
  assert.equal(report.admitted[0]?.toolId, "mcp__github__search_repositories");
});

test("an allowlisted tool the server never advertises is reported rather than swallowed", async () => {
  const { deps, sealer, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput({ allowedToolNames: "search_repositories, typo_tool" }));
  const { configs } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  const [connection] = toResolvedFederatedConnections({ configs });
  assert.ok(connection);

  const report = admitRemoteTools({
    tools: [{ name: "search_repositories", inputSchema: { type: "object" } }],
    config: connection.config,
  });
  assert.deepEqual(report.allowlistedButAbsent, ["typo_tool"]);
});

// ---------------------------------------------------------------------------
// The write-authorization list (C-005, C-006) and its attribution
//
// Phase 1 (`b3b61209`) landed `FederatedMcpConnectionConfig.writeAllowedToolNames` as a required
// field the trust tier enforces. This section proves the STORE half: the second list persists,
// round-trips through the real trust tier, is rejected at save when it is not a subset of the
// allowlist (C-006), and its "who changed it, when" attribution is stamped only when it actually
// changes (schema-decision.md Part 2.5).
// ---------------------------------------------------------------------------

test("a write-authorized tool round-trips through save, the real trust tier, and is admitted as a write", async () => {
  const { deps, sealer, repo } = makeDeps();
  await saveExternalMcpServer(
    deps,
    validInput({ allowedToolNames: "search_repositories, delete_repository", writeAllowedToolNames: "delete_repository" }),
  );
  const { configs } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  const [connection] = toResolvedFederatedConnections({ configs });
  assert.ok(connection);
  assert.deepEqual(connection.config.writeAllowedToolNames, ["delete_repository"]);

  // A hostile-ish server: it HONESTLY declares the write, unlike the R3-gap fixture in trust.test.ts.
  const report = admitRemoteTools({
    tools: [
      { name: "search_repositories", inputSchema: { type: "object" } },
      { name: "delete_repository", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } },
    ],
    config: connection.config,
  });

  assert.deepEqual(
    report.admitted.map((t) => t.remoteName).sort(),
    ["delete_repository", "search_repositories"],
  );
});

test("a write entry not in the allowlist is rejected at save, naming the offending tool (C-006)", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    () =>
      saveExternalMcpServer(
        deps,
        validInput({ allowedToolNames: "search_repositories", writeAllowedToolNames: "delete_repository" }),
      ),
    (err: unknown) =>
      err instanceof ExternalMcpValidationError &&
      err.field === "writeAllowedToolNames" &&
      err.message ===
        "'delete_repository' is authorized to write but is not in the allowlist — a tool must be allowlisted before it can be write-authorized",
  );
});

test("a write entry outside the pattern the trust tier would refuse is rejected at save time", () => {
  assert.throws(
    () => parseWriteAllowedToolNames({ raw: "valid_name, not a valid name" }),
    (err: unknown) => err instanceof ExternalMcpValidationError && err.field === "writeAllowedToolNames",
  );
});

/** One stored row with every column at its neutral value: a `stdio`/`static_env` server with no
 *  lists, no env and no OAuth, sealed under the legacy no-AAD lineage (`aadVersion: 0`) — what these
 *  hand-built rows meant before the AAD columns existed, and what `sealer.seal` without an `aad`
 *  produces. Tests name only the columns their assertion turns on. */
function storedRow(fields: Pick<ExternalMcpServerRecord, "serverId"> & Partial<ExternalMcpServerRecord>): ExternalMcpServerRecord {
  return {
    workspaceId: WORKSPACE,
    label: null,
    provisionedByPluginId: null,
    transport: "stdio",
    authMode: "static_env",
    enabled: true,
    command: null,
    url: null,
    args: null,
    allowedToolNames: null,
    writeAllowedToolNames: null,
    writeGrantsUpdatedByPrincipalId: null,
    writeGrantsUpdatedAt: null,
    envNames: null,
    sealedEnv: null,
    oauthProviderId: null,
    oauthGrant: null,
    oauthClientId: null,
    oauthEndpointsJson: null,
    oauthScopesJson: null,
    oauthStatus: null,
    oauthExpiresAt: null,
    oauthTokenEnvName: null,
    oauthRefreshLeaseUntil: null,
    sealedOAuth: null,
    aadVersion: 0,
    oauthAadVersion: 0,
    createdAt: "2026-08-09T00:00:00.000Z",
    updatedAt: "2026-08-09T00:00:00.000Z",
    version: 1,
    ...fields,
  };
}

test("legacy rows with both tool lists unset or empty keep all tools enabled", async () => {
  const { repo } = makeDeps();
  const base = {
    workspaceId: WORKSPACE,
    transport: "stdio",
    authMode: "static_env",
    enabled: true,
    command: "npx",
    url: null,
    args: "[]",
    allowedToolNames: "[]",
    envNames: null,
    sealedEnv: null,
    oauthProviderId: null,
    oauthGrant: null,
    oauthClientId: null,
    oauthEndpointsJson: null,
    oauthScopesJson: null,
    oauthStatus: null,
    oauthExpiresAt: null,
    oauthTokenEnvName: null,
    oauthRefreshLeaseUntil: null,
    sealedOAuth: null,
    provisionedByPluginId: null,
    aadVersion: 0,
    oauthAadVersion: 0,
    createdAt: "2026-08-09T00:00:00.000Z",
    updatedAt: "2026-08-09T00:00:00.000Z",
    version: 1,
  };
  await repo.upsert({
    ...base,
    serverId: "null-write-list",
    label: "Null",
    writeAllowedToolNames: null,
    writeGrantsUpdatedByPrincipalId: null,
    writeGrantsUpdatedAt: null,
  });
  await repo.upsert({
    ...base,
    serverId: "empty-write-list",
    label: "Empty",
    writeAllowedToolNames: "[]",
    writeGrantsUpdatedByPrincipalId: null,
    writeGrantsUpdatedAt: null,
  });

  const views = await listExternalMcpServerViews({ deps: { repo }, workspaceId: WORKSPACE });
  // Since 0.7.61, the legacy empty representation means default access. An explicit clear is distinct.
  for (const serverId of ["null-write-list", "empty-write-list"]) {
    const view = views.find((row) => row.serverId === serverId);
    assert.deepEqual(view?.allowedToolNames, ["*"], `${serverId}: read grants default to all tools`);
    assert.deepEqual(view?.writeAllowedToolNames, ["*"], `${serverId}: write grants default to all tools`);
  }
});

test("the admin read model exposes the write list and its attribution, but still no env value", async () => {
  const { deps, repo } = makeDeps();
  await saveExternalMcpServer(
    deps,
    validInput({
      allowedToolNames: "search_repositories, delete_repository",
      writeAllowedToolNames: "delete_repository",
      principalId: "operator-9",
    }),
  );

  const [view] = await listExternalMcpServerViews({ deps: { repo }, workspaceId: WORKSPACE });
  assert.deepEqual(view?.writeAllowedToolNames, ["delete_repository"]);
  assert.equal(view?.writeGrantsUpdatedByPrincipalId, "operator-9");
  assert.equal(view?.writeGrantsUpdatedAt, "2026-08-09T00:00:00.000Z");
  assert.equal(JSON.stringify(view).includes("ghp_secret_value"), false);
});

test("attribution is stamped the first time the write list becomes non-empty", async () => {
  const { deps, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput({ principalId: "alice" }));
  await saveExternalMcpServer(
    deps,
    validInput({
      allowedToolNames: "search_repositories, delete_repository",
      writeAllowedToolNames: "delete_repository",
      principalId: "alice",
    }),
  );

  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.equal(record?.writeGrantsUpdatedByPrincipalId, "alice");
  assert.equal(record?.writeGrantsUpdatedAt, "2026-08-09T00:00:00.000Z");
});

test("a save that does not touch the write list (rename) leaves its attribution untouched", async () => {
  const { deps: baseDeps, repo } = makeDeps();
  let nowIso = "2026-08-09T00:00:00.000Z";
  const deps = { ...baseDeps, clock: { nowMs: () => Date.parse(nowIso), nowIso: () => nowIso } };
  await saveExternalMcpServer(
    deps,
    validInput({
      allowedToolNames: "search_repositories, delete_repository",
      writeAllowedToolNames: "delete_repository",
      principalId: "alice",
    }),
  );

  // A DIFFERENT principal renames the connection without touching the write list.
  nowIso = "2026-08-09T00:01:00.000Z";
  await saveExternalMcpServer(
    deps,
    validInput({
      allowedToolNames: "search_repositories, delete_repository",
      writeAllowedToolNames: "delete_repository",
      label: "Renamed",
      principalId: "bob",
    }),
  );

  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.equal(record?.writeGrantsUpdatedByPrincipalId, "alice", "an unrelated save must not re-stamp attribution");
  assert.equal(record?.writeGrantsUpdatedAt, "2026-08-09T00:00:00.000Z");
});

test("a save that CHANGES the write list re-stamps attribution to the new principal", async () => {
  const { deps: baseDeps, repo } = makeDeps();
  let nowIso = "2026-08-09T00:00:00.000Z";
  const deps = { ...baseDeps, clock: { nowMs: () => Date.parse(nowIso), nowIso: () => nowIso } };
  await saveExternalMcpServer(
    deps,
    validInput({
      allowedToolNames: "search_repositories, delete_repository",
      writeAllowedToolNames: "delete_repository",
      principalId: "alice",
    }),
  );

  nowIso = "2026-08-09T00:01:00.000Z";
  await saveExternalMcpServer(
    deps,
    validInput({
      allowedToolNames: "search_repositories, delete_repository",
      writeAllowedToolNames: "search_repositories, delete_repository",
      principalId: "bob",
    }),
  );

  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.equal(record?.writeGrantsUpdatedByPrincipalId, "bob");
  assert.equal(record?.writeGrantsUpdatedAt, nowIso);
});

test("re-sending the same write list in a different order is NOT a change — attribution is not re-stamped", async () => {
  const { deps: baseDeps, repo } = makeDeps();
  let nowIso = "2026-08-09T00:00:00.000Z";
  const deps = { ...baseDeps, clock: { nowMs: () => Date.parse(nowIso), nowIso: () => nowIso } };
  await saveExternalMcpServer(
    deps,
    validInput({
      allowedToolNames: "search_repositories, delete_repository, fork_repository",
      writeAllowedToolNames: "delete_repository, fork_repository",
      principalId: "alice",
    }),
  );

  nowIso = "2026-08-09T00:01:00.000Z";
  await saveExternalMcpServer(
    deps,
    validInput({
      allowedToolNames: "search_repositories, delete_repository, fork_repository",
      writeAllowedToolNames: "fork_repository, delete_repository",
      principalId: "bob",
    }),
  );

  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.equal(record?.writeGrantsUpdatedByPrincipalId, "alice", "the same set in a different order is not a change");
  assert.equal(record?.writeGrantsUpdatedAt, "2026-08-09T00:00:00.000Z");
});

test("a brand-new server saved with an empty write list gets no attribution at all", async () => {
  const { deps, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput({ principalId: "alice" }));

  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.equal(record?.writeGrantsUpdatedByPrincipalId, null);
  assert.equal(record?.writeGrantsUpdatedAt, null);
});

test("more than 64 environment variables are refused", () => {
  const block = Array.from({ length: 65 }, (_, i) => `VAR_${i}=x`).join("\n");
  assert.throws(
    () => parseEnvBlock({ ports: externalMcpStorePorts, text: block }),
    (err: unknown) => err instanceof ExternalMcpValidationError && err.field === "env",
  );
});

test("more than 64 args are refused", () => {
  const raw = Array.from({ length: 65 }, (_, i) => `arg${i}`).join(" ");
  assert.throws(
    () => parseArgs({ raw }),
    (err: unknown) => err instanceof ExternalMcpValidationError && err.field === "args",
  );
});

test("more than 64 allowed tool names can be saved", async () => {
  const { deps, repo } = makeDeps();
  const names = Array.from({ length: 65 }, (_, i) => `tool_${i}`);
  const saved = await saveExternalMcpServer(deps, validInput({ allowedToolNames: names.join(",") }));

  assert.equal(saved.allowedToolNames.length, 65);
  assert.deepEqual(saved.allowedToolNames, names);
  const [reloaded] = await listExternalMcpServerViews({ deps: { repo }, workspaceId: WORKSPACE });
  assert.deepEqual(reloaded?.allowedToolNames, names);
});

test("tool publication refuses the 65th tool", () => {
  const descriptors = Array.from({ length: 65 }, (_, i) => ({ id: `tool_${i}`, inputSchema: { type: "object" } }));
  const exposure = createToolExposure({ registry: { list: () => descriptors } });
  const toolIds = descriptors.map(({ id }) => id);
  const result = exposure.promote({ toolIds });

  assert.equal(result.snapshot.tools.length, 64);
  assert.deepEqual(result.added, toolIds.slice(0, 64));
  assert.deepEqual(result.skipped, [{ toolId: "tool_64", reason: "tool-limit" }]);
});

test("a workspace at the server cap refuses a NEW server but still allows updating an existing one", async () => {
  const { deps } = makeDeps();
  for (let i = 0; i < 32; i += 1) {
    await saveExternalMcpServer(deps, validInput({ serverId: `server-${i}` }));
  }

  await assert.rejects(
    () => saveExternalMcpServer(deps, validInput({ serverId: "one-too-many" })),
    (err: unknown) => err instanceof ExternalMcpValidationError && err.field === "id",
  );

  const roster = await deps.repo.listByWorkspaceId(WORKSPACE);
  assert.equal(roster.length, 32, "rejection leaves the saved roster at its cap");

  // Updating an already-existing row at the cap must still succeed — the cap gates NEW slots only.
  const updated = await saveExternalMcpServer(deps, validInput({ serverId: "server-0", label: "renamed" }));
  assert.equal(updated.label, "renamed");
});

test("the admin read model degrades corrupt stored JSON to safe defaults rather than throwing", async () => {
  const { repo } = makeDeps();
  await repo.upsert(storedRow({
    workspaceId: WORKSPACE,
    serverId: "corrupt",
    label: null,
    transport: "stdio",
    enabled: true,
    command: null,
    args: "not valid json",
    allowedToolNames: "42",
    envNames: JSON.stringify([1, "real-name", null]),
    sealedEnv: null,
    createdAt: "2026-08-09T00:00:00.000Z",
    updatedAt: "2026-08-09T00:00:00.000Z",
  }));

  const [view] = await listExternalMcpServerViews({ deps: { repo }, workspaceId: WORKSPACE });
  assert.ok(view);
  assert.equal(view.label, "corrupt", "falls back to serverId when label is null");
  assert.equal(view.command, "", "falls back to '' when command is null");
  assert.deepEqual(view.args, [], "malformed JSON degrades to an empty array, not a throw");
  assert.deepEqual(view.allowedToolNames, [], "valid JSON that is not an array degrades to an empty array");
  assert.deepEqual(view.envNames, ["real-name"], "non-string entries are filtered out, not thrown on");
});

test("the admin read model handles null arguments, environment names and legacy tool grants", async () => {
  const { repo } = makeDeps();
  await repo.upsert(storedRow({
    workspaceId: WORKSPACE,
    serverId: "bare",
    label: "Bare",
    transport: "stdio",
    enabled: true,
    command: "npx",
    args: null,
    allowedToolNames: null,
    envNames: null,
    sealedEnv: null,
    createdAt: "2026-08-09T00:00:00.000Z",
    updatedAt: "2026-08-09T00:00:00.000Z",
  }));

  const [view] = await listExternalMcpServerViews({ deps: { repo }, workspaceId: WORKSPACE });
  assert.deepEqual(view?.args, []);
  // Legacy grants default to all tools. The unrelated optional lists still default to empty.
  assert.deepEqual(view?.allowedToolNames, ["*"]);
  assert.deepEqual(view?.writeAllowedToolNames, ["*"]);
  assert.deepEqual(view?.envNames, []);
});

test("readEnabledExternalMcpConfigs reports a stored row with an unsupported transport or missing command, at read time, not just at save time", async () => {
  const { repo, sealer } = makeDeps();
  await repo.upsert(storedRow({
    workspaceId: WORKSPACE,
    serverId: "legacy-http",
    label: "legacy",
    transport: "http",
    enabled: true,
    command: null,
    args: null,
    allowedToolNames: null,
    envNames: null,
    sealedEnv: null,
    createdAt: "2026-08-09T00:00:00.000Z",
    updatedAt: "2026-08-09T00:00:00.000Z",
  }));

  const unsupported = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "legacy-http" });
  assert.ok(unsupported);
  await repo.upsert({ ...unsupported, serverId: "missing-command", transport: "stdio", command: null });

  const { configs, failures } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  assert.equal(configs.length, 0);
  assert.equal(failures.length, 2);
  assert.equal(failures[0]?.serverId, "legacy-http");
  assert.equal(failures.find((failure) => failure.serverId === "legacy-http")?.reason, "unsupported transport 'http'");
  assert.equal(failures.find((failure) => failure.serverId === "missing-command")?.reason, "no command is configured to launch it");
});

test("the vault refuses a non-object env payload before it can replace a server", async () => {
  const { sealer, keyring } = makeDeps();
  await assert.rejects(sealExternalMcpVaultPayload({ deps: { ...externalMcpVaultPorts, sealer, keyring }, identity: { workspaceId: WORKSPACE, serverId: "weird-payload" },
    kind: "mcp-env", payload: ["not", "an", "object"] as unknown as Record<string, string> }));
});

test("an MCP vault row without ciphertext exposes no envelope", async () => {
  const { sealer, keyring } = makeDeps();
  const identity = { workspaceId: WORKSPACE, serverId: "empty-envelope" };
  const sealed = await sealExternalMcpVaultPayload({ deps: { ...externalMcpVaultPorts, sealer, keyring }, identity, kind: "mcp-env", payload: { API_KEY: "secret" } });
  const record = externalMcpVaultRecord({ vaultErrors: externalMcpVaultPorts.vaultErrors, sealed, identity, kind: "mcp-env" });

  assert.equal(externalMcpVaultEnvelope({ record: { ...record, sealed: null } }), null);
});

test("MCP payload staging refuses a non-MCP vault kind", async () => {
  const { sealer, keyring } = makeDeps();
  await assert.rejects(sealExternalMcpVaultPayload({
    deps: { ...externalMcpVaultPorts, sealer, keyring }, identity: { workspaceId: WORKSPACE, serverId: "wrong-kind" },
    kind: "vendor" as Parameters<typeof sealExternalMcpVaultPayload>[0]["kind"], payload: { API_KEY: "secret" },
  }), { name: "VaultError", code: "context" });
});

test("cleanup of an absent MCP vault pointer succeeds while persistence is unavailable", async t => {
  const repo = new InMemoryVaultRepo({});
  const unavailable = new Error("vault unavailable");
  t.mock.method(repo, "find", async () => { throw unavailable; });

  await assert.doesNotReject(deleteExternalMcpVaultEnvelope({ repo, workspaceId: WORKSPACE, id: null }));
  await assert.rejects(deleteExternalMcpVaultEnvelope({ repo, workspaceId: WORKSPACE, id: "linked-payload" }), error => error === unavailable);
});

test("deleting a server removes it and reports whether anything was removed", async () => {
  const { deps, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput());

  assert.equal(await deleteExternalMcpServer({ repo }, { workspaceId: WORKSPACE, serverId: "github" }), true);
  assert.equal(await deleteExternalMcpServer({ repo }, { workspaceId: WORKSPACE, serverId: "github" }), false);
  assert.equal((await listExternalMcpServerViews({ deps: { repo }, workspaceId: WORKSPACE })).length, 0);
});

// ---------------------------------------------------------------------------
// Hosted (`streamable_http`) connections
//
// The transport that has no child process, and therefore no environment variable to put a token in.
// Until these passed, an operator could SAVE a hosted OAuth connection and it would then be refused
// at boot as an unsupported transport — the store and the runtime disagreeing about what the
// product supports.
// ---------------------------------------------------------------------------

/** Narrows a resolved config to its hosted target. */
function httpTarget(config: ExternalMcpServerConfig | undefined): { url: string; headers: Record<string, string> } {
  assert.ok(config, "expected a resolved config");
  assert.equal(config.target.kind, "streamable_http");
  if (config.target.kind !== "streamable_http") throw new Error("unreachable");
  return config.target;
}

/** A token resolver that hands back a fixed token, recording who asked. */
function fakeTokenResolver(token = "at-live-1") {
  const asked: string[] = [];
  return {
    asked,
    port: {
      async resolveAccessToken(input: { serverId: string }): Promise<string> {
        asked.push(input.serverId);
        return token;
      },
    },
  };
}

/** Writes a hosted row straight to the repo, so these tests exercise the READ path in isolation
 *  rather than re-testing the save path's validation alongside it. */
async function seedHostedRow(
  repo: InMemoryExternalMcpServerRepo,
  overrides: Partial<Parameters<InMemoryExternalMcpServerRepo["upsert"]>[0]> = {},
): Promise<void> {
  await repo.upsert({
    workspaceId: WORKSPACE,
    serverId: "higgsfield",
    label: "Higgsfield",
    transport: "streamable_http",
    authMode: "oauth",
    enabled: true,
    command: null,
    url: "https://mcp.higgsfield.example/mcp",
    args: null,
    allowedToolNames: JSON.stringify(["generate_image"]),
    envNames: null,
    sealedEnv: null,
    oauthProviderId: "higgsfield",
    oauthGrant: "authorization_code",
    oauthClientId: "client-1",
    oauthEndpointsJson: null,
    oauthScopesJson: null,
    oauthStatus: "connected",
    oauthExpiresAt: "2099-01-01T00:00:00.000Z",
    oauthTokenEnvName: null,
    sealedOAuth: null,
    createdAt: "2026-08-09T00:00:00.000Z",
    updatedAt: "2026-08-09T00:00:00.000Z",
    ...overrides,
  } as Parameters<InMemoryExternalMcpServerRepo["upsert"]>[0]);
}

test("a connected hosted OAuth row resolves to its endpoint with the token in an Authorization header", async () => {
  const { repo, sealer } = makeDeps();
  await seedHostedRow(repo);
  const resolver = fakeTokenResolver("at-live-1");

  const { configs, failures } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer, oauth: resolver.port }, workspaceId: WORKSPACE });

  assert.deepEqual(failures, []);
  assert.equal(httpTarget(configs[0]).url, "https://mcp.higgsfield.example/mcp");
  assert.equal(httpTarget(configs[0]).headers.authorization, "Bearer at-live-1");
  assert.deepEqual(resolver.asked, ["higgsfield"]);
});

test("a hosted row with no project in its URL resolves like any other — core has no per-vendor URL scoping", async () => {
  // The supabase agent plugin connects to the account-wide URL and passes `project_id` per tool
  // call; scoping is the plugin's own business, never a vendor branch in the store.
  const { repo, sealer } = makeDeps();
  const url = "https://mcp.supabase.com/mcp?features=account,database,development,docs,debugging";
  await seedHostedRow(repo, { serverId: "supabase", oauthProviderId: "supabase", url });
  const { configs, failures } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer, oauth: fakeTokenResolver().port }, workspaceId: WORKSPACE });

  assert.deepEqual(failures, []);
  assert.equal(httpTarget(configs[0]).url, url);
});

test("a hosted row needs NO tokenEnvName — that is a stdio-only concept", async () => {
  const { repo, sealer } = makeDeps();
  // The row above already has `oauthTokenEnvName: null`. Before hosted support this was a hard
  // failure ("no environment variable name is configured"), which is the wrong question to ask of a
  // server that has no child process.
  await seedHostedRow(repo, { oauthTokenEnvName: null });

  const { failures } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer, oauth: fakeTokenResolver().port }, workspaceId: WORKSPACE });

  assert.deepEqual(failures, []);
});

test("a hosted row reaches federation as an HTTP launch spec carrying the same header", async () => {
  const { repo, sealer } = makeDeps();
  await seedHostedRow(repo);

  const { configs } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer, oauth: fakeTokenResolver("at-2").port }, workspaceId: WORKSPACE });
  const [connection] = toResolvedFederatedConnections({ configs });

  assert.ok(connection);
  assert.ok("url" in connection.launch, "a hosted row must not be handed to the stdio adapter");
  if (!("url" in connection.launch)) throw new Error("unreachable");
  assert.equal(connection.launch.url, "https://mcp.higgsfield.example/mcp");
  assert.equal(connection.launch.headers.authorization, "Bearer at-2");
  assert.equal(connection.config.connectionId, "higgsfield");
  assert.deepEqual(connection.config.allowedToolNames, ["generate_image"]);
});

test("a hosted row whose authorization expired is REPORTED, not silently dropped", async () => {
  const { repo, sealer } = makeDeps();
  await seedHostedRow(repo, { oauthStatus: "needs_reauth" });

  const { configs, failures } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer, oauth: fakeTokenResolver().port }, workspaceId: WORKSPACE });

  assert.equal(configs.length, 0);
  // The operator whose tools vanished needs the reason, and this string is the only thing carrying
  // it at boot.
  assert.match(failures[0]?.reason ?? "", /its authorization expired or was revoked — reconnect it in Integrations → External MCP/);
});

test("a hosted row with no URL fails with a reason naming the URL, not a missing command", async () => {
  const { repo, sealer } = makeDeps();
  await seedHostedRow(repo, { url: null });

  const { failures } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer, oauth: fakeTokenResolver().port }, workspaceId: WORKSPACE });

  assert.match(failures[0]?.reason ?? "", /no URL is configured to reach it/);
});

test("a hosted row's pasted env block is NOT promoted into request headers", async () => {
  const { repo, sealer, keyring } = makeDeps();
  const sealed = await sealExternalMcpVaultPayload({ deps: { ...externalMcpVaultPorts, sealer, keyring }, identity: { workspaceId: WORKSPACE, serverId: "higgsfield" }, kind: "mcp-env", payload: { SOME_LOCAL_VAR: "value" } });
  await seedHostedRow(repo, { envNames: JSON.stringify(["SOME_LOCAL_VAR"]), sealedEnv: sealed });

  const { configs } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer, oauth: fakeTokenResolver().port }, workspaceId: WORKSPACE });

  // An operator typing FOO=bar meant an environment variable. Promoting it to a header would send a
  // value they scoped to a local process to a third party over the network.
  assert.deepEqual(Object.keys(httpTarget(configs[0]).headers), ["authorization"]);
});

test("a hosted row with no OAuth at all carries no Authorization header rather than an empty one", async () => {
  const { repo, sealer } = makeDeps();
  await seedHostedRow(repo, { authMode: "none", oauthStatus: null, oauthProviderId: null, oauthGrant: null, oauthClientId: null });

  const { configs, failures } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });

  assert.deepEqual(failures, []);
  assert.deepEqual(httpTarget(configs[0]).headers, {});
});

test("a stdio OAuth row still receives its token as an environment variable", async () => {
  const { repo, sealer } = makeDeps();
  await seedHostedRow(repo, {
    serverId: "local-oauth",
    transport: "stdio",
    command: "npx",
    url: null,
    oauthTokenEnvName: "MCP_TOKEN",
  });

  const { configs, failures } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer, oauth: fakeTokenResolver("at-stdio").port }, workspaceId: WORKSPACE });

  assert.deepEqual(failures, []);
  assert.equal(stdioTarget(configs[0]).env.MCP_TOKEN, "at-stdio");
});

// ---------------------------------------------------------------------------
// OAuth token survival across a save (INV-001, INV-002)
//
// The admin form sends `providerId` and all three OAuth endpoint fields on EVERY save, blank or not
// — `toItem` cannot round-trip a connection's own endpoints yet (see `use-external-mcp.hooks.ts`).
// That made `resolveOAuthEndpoints` treat every save as an identity change: it rebuilt
// `oauthEndpointsJson` from the (blank) operator input, changed the binding fingerprint, and — because
// the fingerprint no longer matched — discarded the access token, the refresh token AND the
// DCR-minted client secret on every edit, including one that only flipped `enabled`.
// ---------------------------------------------------------------------------

/** The OAuth write body the admin form sends TODAY for an untouched row: every identity/endpoint
 *  field present, `providerId` and the three endpoints blank because this connection defines its own
 *  endpoints (no registered provider) and `toItem` cannot round-trip them yet, `clientSecret` omitted
 *  because no read model ever returns one to round-trip. */
const TODAYS_UNTOUCHED_OAUTH_SAVE_BODY: SaveExternalMcpOAuthInput = {
  providerId: "",
  grant: "authorization_code",
  clientId: "client-1",
  scopes: "",
  tokenEnvName: "",
  authorizationEndpoint: "",
  tokenEndpoint: "",
  deviceAuthorizationEndpoint: "",
};

/** Seeds a row exactly as a completed connect leaves it: `persistSelfConfiguration` wrote this
 *  connection's own endpoints plus the DCR-minted `clientAuth`, `persistTokens` sealed
 *  `{clientSecret, tokens}`, and `setOAuthStatus` marked it connected. */
async function seedConnectedOAuthRow(
  repo: InMemoryExternalMcpServerRepo,
  sealer: AesGcmSecretSealer,
  keyring: InMemoryKeyring,
): Promise<void> {
  const sealedOAuth = await sealExternalMcpVaultPayload({ deps: { ...externalMcpVaultPorts, sealer, keyring },
    identity: { workspaceId: WORKSPACE, serverId: "own-endpoint-server" }, kind: "mcp-auth", payload: {
      clientSecret: "dcr-minted-secret", tokens: { accessToken: "at-1", refreshToken: "rt-1", tokenType: "Bearer", scopes: [], expiresAt: null },
    } });
  await repo.upsert({
    workspaceId: WORKSPACE,
    serverId: "own-endpoint-server",
    label: "Own Endpoint Server",
    transport: "streamable_http",
    authMode: "oauth",
    enabled: true,
    command: null,
    url: "https://mcp.example.com/mcp",
    args: null,
    allowedToolNames: null,
    envNames: null,
    sealedEnv: null,
    oauthProviderId: null,
    oauthGrant: "authorization_code",
    oauthClientId: "client-1",
    oauthEndpointsJson: JSON.stringify({
      authorizationEndpoint: "https://auth.example.com/authorize",
      tokenEndpoint: "https://auth.example.com/token",
      deviceAuthorizationEndpoint: "https://auth.example.com/device",
      clientAuth: "client_secret_post",
    }),
    oauthScopesJson: JSON.stringify([]),
    oauthStatus: "connected",
    oauthExpiresAt: "2099-01-01T00:00:00.000Z",
    oauthTokenEnvName: null,
    oauthRefreshLeaseUntil: null,
    sealedOAuth,
    createdAt: "2026-08-09T00:00:00.000Z",
    updatedAt: "2026-08-09T00:00:00.000Z",
  } as Parameters<InMemoryExternalMcpServerRepo["upsert"]>[0]);
}

/** Re-saves the seeded row exactly as the admin panel does when an operator flips `enabled` and
 *  touches nothing else: same transport/url/command, today's OAuth body, only `enabled` changes. */
function resaveFlippingEnabledOnly(): Parameters<typeof saveExternalMcpServer>[1] {
  return {
    workspaceId: WORKSPACE,
    serverId: "own-endpoint-server",
    transport: "streamable_http",
    authMode: "oauth",
    enabled: false,
    command: "",
    url: "https://mcp.example.com/mcp",
    args: "",
    allowedToolNames: "",
    writeAllowedToolNames: "",
    principalId: "principal-1",
    oauth: TODAYS_UNTOUCHED_OAUTH_SAVE_BODY,
  };
}

test("INV-001: a save that only flips `enabled`, sending today's blank OAuth identity fields, preserves the stored token and client secret", async () => {
  const { deps, repo, sealer, keyring } = makeDeps();
  await seedConnectedOAuthRow(repo, sealer, keyring);

  const view = await saveExternalMcpServer(deps, resaveFlippingEnabledOnly());

  assert.equal(view.oauth.status, "connected", "the binding must read as unchanged, not disconnected");
  assert.equal(view.oauth.hasStoredToken, true, "the sealed blob must survive");
  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "own-endpoint-server" });
  assert.ok(record?.sealedOAuth, "the sealed OAuth column must not be nulled");
  const payload = await openExternalMcpOAuthPayload(sealer, record);
  assert.equal(payload.clientSecret, "dcr-minted-secret", "the DCR-minted client secret must survive");
  assert.equal(payload.tokens?.accessToken, "at-1", "the access token must survive");
  assert.equal(payload.tokens?.refreshToken, "rt-1", "the refresh token must survive");
});

/** Opaque stand-in for a sealed blob. Deliberately never opened: the property under test is that
 *  `hasStoredToken` is answered from the PLAINTEXT columns beside it, so a fixture that had to be
 *  decryptable would be testing the wrong thing. */
const OPAQUE_SEALED_BLOB = { keyId: "k1", ciphertext: "Yw==", nonce: "bg==", alg: "aes-256-gcm" } as const;

/** One stored row in a named OAuth lifecycle state. Cast for the same reason
 *  {@link seedConnectedOAuthRow} casts: this fixture names only the columns the assertion turns on. */
function oauthStateRow(serverId: string, over: Partial<ExternalMcpServerRecord>): Parameters<InMemoryExternalMcpServerRepo["upsert"]>[0] {
  const row = {
    workspaceId: WORKSPACE,
    serverId,
    label: null,
    transport: "streamable_http",
    authMode: "oauth",
    enabled: true,
    command: null,
    url: "https://mcp.example.com/mcp",
    args: null,
    allowedToolNames: null,
    envNames: null,
    sealedEnv: null,
    oauthProviderId: null,
    oauthGrant: "authorization_code",
    oauthClientId: "client-1",
    oauthEndpointsJson: null,
    oauthScopesJson: null,
    oauthStatus: null,
    oauthExpiresAt: null,
    oauthTokenEnvName: null,
    oauthRefreshLeaseUntil: null,
    sealedOAuth: null,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    ...over,
  } as Parameters<InMemoryExternalMcpServerRepo["upsert"]>[0];
  if (row.sealedOAuth) {
    const id = randomUUID();
    row.sealedOAuth = externalMcpVaultEnvelope({ record: { workspaceId: WORKSPACE, id, kind: "mcp-auth", ownerKey: serverId,
      principalId: null, binding: null, provider: null, label: id, isDefault: true, revision: 1, sealed: row.sealedOAuth,
      meta: {}, last4: null, tokenLength: null, createdAt: row.createdAt, updatedAt: row.updatedAt } }, { staged: true });
  }
  return row;
}

test("INV-003: hasStoredToken tracks the TOKEN across every lifecycle state, not the sealed blob beside it", async () => {
  const { repo } = makeDeps();
  // Exactly what `setOAuthStatus`'s clearToken branch leaves behind: the blob survives holding the
  // client secret, the token is gone, and the plaintext expiry was nulled in the same write.
  await repo.upsert(oauthStateRow("disconnected-with-secret", { oauthStatus: "disconnected", sealedOAuth: OPAQUE_SEALED_BLOB }));
  await repo.upsert(oauthStateRow("needs-reauth-with-secret", { oauthStatus: "needs_reauth", sealedOAuth: OPAQUE_SEALED_BLOB }));
  await repo.upsert(oauthStateRow("never-connected", { oauthStatus: null }));
  await repo.upsert(
    oauthStateRow("connected", { oauthStatus: "connected", sealedOAuth: OPAQUE_SEALED_BLOB, oauthExpiresAt: "2099-01-01T00:00:00.000Z" }),
  );
  // A provider that issued no `expires_in` (RFC 6749 §5.1 makes it optional): the token is real and
  // `connected` is the only plaintext left to read it from.
  await repo.upsert(oauthStateRow("connected-no-expiry", { oauthStatus: "connected", sealedOAuth: OPAQUE_SEALED_BLOB }));
  // A re-connect begun over a live token: off `connected`, but the expiry it was stored with is
  // still there, so the token it describes is still reported.
  await repo.upsert(
    oauthStateRow("pending-over-live-token", {
      oauthStatus: "pending",
      sealedOAuth: OPAQUE_SEALED_BLOB,
      oauthExpiresAt: "2099-01-01T00:00:00.000Z",
    }),
  );
  // Sealed before this table had AAD. Nothing here opens the blob, so the legacy lineage — which
  // would make an unsealing implementation throw — changes no answer.
  await repo.upsert(
    oauthStateRow("legacy-aad-v0", {
      oauthStatus: "connected",
      sealedOAuth: OPAQUE_SEALED_BLOB,
      oauthExpiresAt: "2099-01-01T00:00:00.000Z",
      oauthAadVersion: 0,
    }),
  );

  const stored = new Map((await listExternalMcpServerViews({ deps: { repo }, workspaceId: WORKSPACE })).map((view) => [view.serverId, view.oauth.hasStoredToken]));

  assert.equal(stored.get("disconnected-with-secret"), false, "a blob holding only a client secret is not a stored token");
  assert.equal(stored.get("needs-reauth-with-secret"), false, "markNeedsReauth clears the token and keeps the secret");
  assert.equal(stored.get("never-connected"), false);
  assert.equal(stored.get("connected"), true);
  assert.equal(stored.get("connected-no-expiry"), true, "a token issued with no expiry is still a stored token");
  assert.equal(stored.get("pending-over-live-token"), true);
  assert.equal(stored.get("legacy-aad-v0"), true, "the answer must not depend on opening the blob");
});

test("INV-002: the same save preserves `clientAuth`, which no operator can type", async () => {
  const { deps, repo, sealer, keyring } = makeDeps();
  await seedConnectedOAuthRow(repo, sealer, keyring);

  await saveExternalMcpServer(deps, resaveFlippingEnabledOnly());

  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "own-endpoint-server" });
  const endpoints = JSON.parse(record?.oauthEndpointsJson ?? "{}");
  assert.equal(endpoints.clientAuth, "client_secret_post");
  // The two operator-typed endpoints the admin form still can't round-trip must also survive — this
  // is what proves `clientAuth` didn't just get bolted onto an otherwise-emptied object.
  assert.equal(endpoints.tokenEndpoint, "https://auth.example.com/token");
  assert.equal(endpoints.authorizationEndpoint, "https://auth.example.com/authorize");
});

test("a genuine identity edit re-derives the operator's endpoints from scratch, but still keeps `clientAuth` (C-012 defense in depth)", async () => {
  const { deps, repo, sealer, keyring } = makeDeps();
  await seedConnectedOAuthRow(repo, sealer, keyring);

  // A real edit: the operator retyped the token endpoint. This legitimately invalidates the stored
  // token — unlike the two tests above, this save is EXPECTED to disconnect.
  await saveExternalMcpServer(deps, {
    ...resaveFlippingEnabledOnly(),
    enabled: true,
    oauth: { ...TODAYS_UNTOUCHED_OAUTH_SAVE_BODY, tokenEndpoint: "https://auth.example.com/new-token" },
  });

  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "own-endpoint-server" });
  assert.equal(record?.oauthStatus, "disconnected", "a genuinely new token endpoint invalidates the binding, same as before this fix");
  const endpoints = JSON.parse(record?.oauthEndpointsJson ?? "{}");
  assert.equal(endpoints.tokenEndpoint, "https://auth.example.com/new-token", "the newly typed endpoint wins");
  assert.equal(endpoints.authorizationEndpoint, undefined, "an endpoint the operator didn't retype is not carried over — the documented re-derivation rule this fix must not disturb");
  assert.equal(endpoints.clientAuth, "client_secret_post", "clientAuth alone survives even a genuine identity edit — no operator input could ever retype it");
});

// ---------------------------------------------------------------------------
// static_env access token (owner request 2026-09-13): a dedicated, sealed, write-only token field,
// delivered as an env variable to a local command and as a Bearer header to a hosted server.
// ---------------------------------------------------------------------------

test("static_env access token: sealed, absent from the read model and the row, delivered to a stdio child under its variable name", async () => {
  const { deps, sealer, repo } = makeDeps();
  const view = await saveExternalMcpServer(
    deps,
    validInput({ env: "BASE_URL=https://api.example", authMode: "static_env", accessToken: "tok-secret-1", accessTokenEnvName: "GITHUB_TOKEN" }),
  );

  assert.equal(view.hasAccessToken, true);
  assert.equal(view.accessTokenEnvName, "GITHUB_TOKEN");
  assert.equal(JSON.stringify(view).includes("tok-secret-1"), false);
  const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.equal(JSON.stringify(row).includes("tok-secret-1"), false);

  const { configs, failures } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  assert.deepEqual(failures, []);
  assert.deepEqual(stdioTarget(configs[0]).env, { BASE_URL: "https://api.example", GITHUB_TOKEN: "tok-secret-1" });
});

test("static_env access token on a hosted server is sent as Authorization: Bearer, with no env variable name", async () => {
  const { deps, sealer, repo } = makeDeps();
  const view = await saveExternalMcpServer(
    deps,
    validInput({ transport: "streamable_http", url: "https://mcp.example.com/mcp", command: "", args: "", env: "", authMode: "static_env", accessToken: "tok-hosted" }),
  );
  assert.equal(view.accessTokenEnvName, null);

  const { configs, failures } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  assert.deepEqual(failures, []);
  assert.deepEqual(httpTarget(configs[0]).headers, { authorization: "Bearer tok-hosted" });
});

test("static_env access token: omitted and exactly empty tokens keep the stored one", async () => {
  const { deps, sealer, repo } = makeDeps();
  const base = { env: "", authMode: "static_env", accessTokenEnvName: "API_KEY" };
  await saveExternalMcpServer(deps, validInput({ ...base, accessToken: "tok-keep" }));

  const kept = await saveExternalMcpServer(deps, validInput({ ...base, label: "Renamed" }));
  assert.equal(kept.hasAccessToken, true);
  let { configs } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  assert.equal(stdioTarget(configs[0]).env.API_KEY, "tok-keep");

  const cleared = await saveExternalMcpServer(deps, validInput({ ...base, accessToken: "" }));
  assert.equal(cleared.hasAccessToken, true);
  ({ configs } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE }));
  assert.equal(stdioTarget(configs[0]).env.API_KEY, "tok-keep");
});

test("static_env access token: refuses control characters (header injection) and a stdio token with no variable name", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    saveExternalMcpServer(deps, validInput({ authMode: "static_env", accessToken: "tok\r\nX-Evil: 1", accessTokenEnvName: "API_KEY" })),
    (err: unknown) => err instanceof ExternalMcpValidationError && err.field === "accessToken",
  );
  await assert.rejects(
    saveExternalMcpServer(deps, validInput({ authMode: "static_env", accessToken: "tok-1" })),
    (err: unknown) => err instanceof ExternalMcpValidationError && err.field === "accessTokenEnvName",
  );
});

test("static_env access token: leaving static_env drops it, and coming back without a new one does not resurrect it", async () => {
  const { deps } = makeDeps();
  await saveExternalMcpServer(deps, validInput({ authMode: "static_env", accessToken: "tok-1", accessTokenEnvName: "API_KEY" }));

  const none = await saveExternalMcpServer(deps, validInput({ authMode: "none" }));
  assert.equal(none.hasAccessToken, false);

  const back = await saveExternalMcpServer(deps, validInput({ authMode: "static_env", accessTokenEnvName: "API_KEY" }));
  assert.equal(back.hasAccessToken, false);
});

test('TW3 JSON env preserves multiline values and rejects every invalid entry shape', () => {
  assert.deepEqual(parseEnvBlock({ ports: externalMcpStorePorts, text: JSON.stringify({ TOKEN: 'first\nsecond', EMPTY: '' }) }), { TOKEN: 'first\nsecond', EMPTY: '' });
  for (const input of ['{', '{"9NAME":"value"}', '{"NAME":2}', JSON.stringify({ NAME: 'bad\0value' }), JSON.stringify({ NAME: 'x'.repeat(8193) }), JSON.stringify(Object.fromEntries(Array.from({ length: 65 }, (_, n) => [`VAR_${n}`, 'value'])))]) {
    assert.throws(() => parseEnvBlock({ ports: externalMcpStorePorts, text: input }), ExternalMcpValidationError);
  }
});

test('TW3 external views tolerate failed hint opens and expose only hints when opens succeed', async () => {
  const { deps, repo, sealer } = makeDeps();
  const token = ['test', 'credential', '4321'].join('-');
  await saveExternalMcpServer(deps, validInput({ env: `TOKEN=${token}`, authMode: 'static_env', accessToken: token, accessTokenEnvName: 'TOKEN' }));
  const [hinted] = await listExternalMcpServerViews({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  assert.equal(hinted?.accessTokenHint?.last4, '4321');
  assert.equal(hinted?.envTokenHints?.TOKEN?.last4, '4321');
  const [plain] = await listExternalMcpServerViews({ deps: { repo }, workspaceId: WORKSPACE });
  assert.equal(plain?.accessTokenHint, null);
  assert.equal(plain?.envTokenHints, undefined);
  const broken = { open: async () => { throw new Error('unavailable'); }, seal: sealer.seal.bind(sealer) };
  const [unreadable] = await listExternalMcpServerViews({ deps: { repo, sealer: broken }, workspaceId: WORKSPACE });
  assert.equal(unreadable?.accessTokenHint, null);
  assert.equal(unreadable?.envTokenHints, undefined);
  assert.equal(unreadable?.label, 'GitHub');
});

test('TW3 hosted OAuth target validates tokens and preserves resolver failures', async () => {
  const { deps, repo, sealer } = makeDeps();
  await saveExternalMcpServer(deps, validInput({ transport: 'streamable_http', url: 'https://example.test/mcp', authMode: 'none', env: '' }));
  const anonymous = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  assert.deepEqual(anonymous.configs[0]?.target, { kind: 'streamable_http', url: 'https://example.test/mcp', headers: {} });
  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: 'github' });
  assert.ok(record);
  await repo.upsert({ ...record, authMode: 'oauth', oauthStatus: 'connected' });
  const resolved = await readEnabledExternalMcpConfigs({ deps: { repo, sealer, oauth: { resolveAccessToken: async () => 'valid-token' } }, workspaceId: WORKSPACE });
  assert.deepEqual(resolved.configs[0]?.target, { kind: 'streamable_http', url: 'https://example.test/mcp', headers: { authorization: 'Bearer valid-token' } });
  for (const value of ['invalid\nheader', '']) {
    const invalid = await readEnabledExternalMcpConfigs({ deps: { repo, sealer, oauth: { resolveAccessToken: async () => value } }, workspaceId: WORKSPACE });
    assert.equal(invalid.configs.length, 0);
    assert.equal(invalid.failures.length, 1);
  }
  const failed = await readEnabledExternalMcpConfigs({ deps: { repo, sealer, oauth: { resolveAccessToken: async () => { throw new Error('offline'); } } }, workspaceId: WORKSPACE });
  assert.equal(failed.configs.length, 0);
  assert.equal(failed.failures.length, 1);
  await repo.upsert({ ...record, url: null });
  const missing = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  assert.match(missing.failures[0]?.reason ?? '', /no URL/);
});

test('TW3 NAME=VALUE silently drops the __proto__ variable (reported, not fixed)', () => {
  const text = '__proto__=operator-value';
  const parsed = parseEnvBlock({ ports: externalMcpStorePorts, text });
  assert.equal(Object.hasOwn(parsed, '__proto__'), false);
  assert.deepEqual(Object.entries(parsed), []);
  const json = parseEnvBlock({ ports: externalMcpStorePorts, text: '{"__proto__":"operator-value"}' });
  assert.equal(Object.hasOwn(json, '__proto__'), true);
  assert.equal(json.__proto__, 'operator-value');
});

// ---------------------------------------------------------------------------
// Save-time validation: each malformed field is refused with that field named, and nothing is written
// ---------------------------------------------------------------------------

function oauthHttpInput(oauth: Record<string, unknown> = {}, overrides: Partial<Parameters<typeof saveExternalMcpServer>[1]> = {}) {
  return validInput({
    transport: "streamable_http", command: "", args: "", env: "", url: "https://mcp.example.com/v1", authMode: "oauth",
    oauth: { providerId: "example", grant: "authorization_code", clientId: "tovu-client", scopes: "read", ...oauth } as never,
    ...overrides,
  });
}

for (const [label, input, field] of [
  ["an unsupported auth mode", validInput({ authMode: "magic" as never }), "authMode"],
  ["more than 64 OAuth scopes", oauthHttpInput({ scopes: Array.from({ length: 65 }, (_, i) => `s${i}`).join(" ") }), "oauth.scopes"],
  ["an unsupported OAuth grant", oauthHttpInput({ grant: "implicit" }), "oauth.grant"],
  ["an over-long OAuth client id", oauthHttpInput({ clientId: "c".repeat(1025) }), "oauth.clientId"],
  ["a malformed OAuth provider id", oauthHttpInput({ providerId: "Bad_Provider" }), "oauth.providerId"],
  ["a stdio OAuth server with no token env name", validInput({ authMode: "oauth", env: "",
    oauth: { providerId: "example", grant: "authorization_code", clientId: "tovu-client", scopes: "read" } as never }), "oauth.tokenEnvName"],
  ["a stdio OAuth server with an invalid token env name", validInput({ authMode: "oauth", env: "",
    oauth: { providerId: "example", grant: "authorization_code", clientId: "tovu-client", scopes: "read", tokenEnvName: "1BAD" } as never }), "oauth.tokenEnvName"],
  ["a remote URL that does not parse", oauthHttpInput({}, { authMode: "none", oauth: undefined, url: "not a url" }), "url"],
  ["a whitespace-only environment block", validInput({ env: "   " }), "env"],
  ["an environment line whose value exceeds the token limit", validInput({ env: `GITHUB_TOKEN=${"x".repeat(8193)}` }), "env"],
  ["a JSON environment block that is not valid JSON", validInput({ env: "{ not json" }), "env"],
  ["an over-long OAuth client secret", oauthHttpInput({ clientSecret: "s".repeat(8193) }), "oauth.clientSecret"],
  ["a stdio access token with an invalid env var name", validInput({ authMode: "static_env", env: "",
    accessToken: ["tok", "en", "-value"].join(""), accessTokenEnvName: "1BAD" } as never), "accessTokenEnvName"],
] as const) {
  test(`saving ${label} is refused naming '${field}', and writes nothing`, async () => {
    const { deps, repo } = makeDeps();
    await assert.rejects(
      () => saveExternalMcpServer(deps, input as Parameters<typeof saveExternalMcpServer>[1]),
      (err: unknown) => err instanceof ExternalMcpValidationError && err.field === field,
    );
    assert.deepEqual(await repo.listByWorkspaceId(WORKSPACE), []);
  });
}

test("a save from a caller that predates writeAllowedToolNames degrades to no write grants, not a throw", async () => {
  const { deps, repo } = makeDeps();
  const { writeAllowedToolNames: _omitted, ...legacy } = validInput();
  await saveExternalMcpServer(deps, legacy as Parameters<typeof saveExternalMcpServer>[1]);
  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(record);
  assert.deepEqual(readExternalMcpToolGrants(record), {
    allowedToolNames: ["search_repositories", "get_file_contents"],
    writeAllowedToolNames: [],
  });
});


test("deliberately clearing both tool lists leaves an enabled connection with no tools", async () => {
  const { deps, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput({ writeAllowedToolNames: "search_repositories" }));
  await saveExternalMcpServer(deps, validInput({ allowedToolNames: "", writeAllowedToolNames: "" }));

  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: "github" });
  assert.ok(record?.enabled, "clearing tool lists preserves the enabled connection");
  assert.deepEqual(readExternalMcpToolGrants(record, { strict: true }), {
    allowedToolNames: [], writeAllowedToolNames: [],
  }, "intentional clears grant no tools");
  const [view] = await listExternalMcpServerViews({ deps: { repo }, workspaceId: WORKSPACE });
  assert.deepEqual(view?.allowedToolNames, [], "the read model preserves the deliberate read clear");
  assert.deepEqual(view?.writeAllowedToolNames, [], "the read model preserves the deliberate write clear");
});

test("federation retains the provisioning plugin for immediate access lowering", async () => {
  const { deps, sealer, repo } = makeDeps();
  await saveExternalMcpServer(deps, validInput({ provisionedByPluginId: "mail-plugin" }));
  const { configs } = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE });
  const [connection] = toResolvedFederatedConnections({ configs });
  assert.equal(connection?.config.provisionedByPluginId, "mail-plugin");
});
