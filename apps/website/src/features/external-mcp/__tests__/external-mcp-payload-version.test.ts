import { externalMcpVaultRecord, sealExternalMcpVaultPayload } from "@jini-ai/mcp/federation/hosted";
import { SITE_KEY_ENV_VAR_NAME } from "../../webhooks/site-key-read-bindings.js";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

process.env[SITE_KEY_ENV_VAR_NAME] ??= randomBytes(32).toString("hex");

import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { EnvOrFileKeyring } from "../../webhooks/keyring.env.js";
import { buildVaultAad } from "@jini-ai/platform/secrets/credential-sets";
import { type VaultMeta } from "@jini-ai/core/contracts/vault";
import { externalMcpVaultPorts } from "../external-mcp-vault.js";
import { openExternalMcpOAuthPayload, sealExternalMcpOAuthPayload } from "../external-mcp-store.js";
import { EXTERNAL_MCP_OAUTH_PAYLOAD_VERSION } from "@jini-ai/mcp/federation/hosted";

/**
 * @file Proof that the sealed OAuth *payload* carries its own schema version.
 *
 * `oauth_aad_version` versions the AAD lineage — how the blob is bound to its row. It says nothing
 * about the shape of the plaintext inside. Without a version in the payload itself, a field can be
 * added but never renamed, changed, or removed: there is nothing to branch on at open time, and the
 * only way out later is a migration over live credentials. This is the cheap end of that trade.
 */

const keyring = new EnvOrFileKeyring({ sources: [{ kind: "env" }] });
const sealer = new AesGcmSecretSealer({ keyring });
const deps = { sealer, keyring };

const WORKSPACE = "workspace-1";
const SERVER = "server-a";
const IDENTITY = { workspaceId: WORKSPACE, serverId: SERVER };

const TOKENS = {
  accessToken: "at-1",
  refreshToken: "rt-1",
  tokenType: "Bearer",
  scopes: ["images:generate"],
  expiresAt: "2026-09-03T00:00:00.000Z" as const,
};

/** Seals a raw object the way a pre-versioning writer did — no `schemaVersion` in the plaintext. */
async function sealLegacy(payload: unknown) {
  return sealExternalMcpVaultPayload({ deps: { ...deps, ...externalMcpVaultPorts }, identity: IDENTITY, kind: "mcp-auth", payload: payload as VaultMeta });
}

test("the sealed plaintext carries a schemaVersion, not just the secret fields", async () => {
  const { sealedOAuth } = await sealExternalMcpOAuthPayload({ deps, identity: IDENTITY, payload: { clientSecret: "s3cr3t", tokens: TOKENS } });
  assert.ok(sealedOAuth);

  // Inspect the actual wire bytes, not the returned object.
  const raw = await sealer.open({ sealed: sealedOAuth }, { aad: buildVaultAad(externalMcpVaultRecord({ vaultErrors: externalMcpVaultPorts.vaultErrors, sealed: sealedOAuth, identity: IDENTITY, kind: "mcp-auth" })) });
  const parsed = JSON.parse(raw) as Record<string, unknown>;

  assert.equal(parsed.schemaVersion, EXTERNAL_MCP_OAUTH_PAYLOAD_VERSION);
  assert.equal(EXTERNAL_MCP_OAUTH_PAYLOAD_VERSION, 1);
});

test("a round trip preserves the client secret and every token field", async () => {
  const { sealedOAuth, oauthAadVersion } = await sealExternalMcpOAuthPayload({ deps, identity: IDENTITY, payload: {
    clientSecret: "s3cr3t",
    tokens: TOKENS,
  } });

  const opened = await openExternalMcpOAuthPayload(sealer, { ...IDENTITY, sealedOAuth, oauthAadVersion });

  assert.equal(opened.clientSecret, "s3cr3t");
  assert.deepEqual(opened.tokens, TOKENS);
});

test("a legacy payload with NO schemaVersion still opens — the payload schema remains compatible inside the vault", async () => {
  const legacy = await sealLegacy({ clientSecret: "legacy-secret", tokens: TOKENS });

  const opened = await openExternalMcpOAuthPayload(sealer, {
    ...IDENTITY,
    sealedOAuth: legacy,
    oauthAadVersion: 1,
  });

  assert.equal(opened.clientSecret, "legacy-secret");
  assert.deepEqual(opened.tokens, TOKENS);
});

test("the version never leaks into the payload callers see", async () => {
  const { sealedOAuth, oauthAadVersion } = await sealExternalMcpOAuthPayload({ deps, identity: IDENTITY, payload: { clientSecret: "s3cr3t" } });
  const opened = await openExternalMcpOAuthPayload(sealer, { ...IDENTITY, sealedOAuth, oauthAadVersion });

  // `schemaVersion` is a wire concern. A caller that saw it could start persisting it back.
  assert.ok(!("schemaVersion" in opened), "schemaVersion must not surface in the opened payload");
});

test("a payload written by a NEWER build is refused loudly rather than silently misread", async () => {
  const future = await sealLegacy({ schemaVersion: 99, clientSecret: "from-the-future" });

  await assert.rejects(
    () => openExternalMcpOAuthPayload(sealer, { ...IDENTITY, sealedOAuth: future, oauthAadVersion: 1 }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(
        err.message,
        "external MCP OAuth payload was written at schema version 99, newer than this build understands (1) — upgrade rather than risk misreading a live credential",
      );
      return true;
    },
  );
});
