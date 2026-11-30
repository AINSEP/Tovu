import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { BootedSite } from "#src/server/__tests__/helpers/unrun-site-boot";

/** Script only the agent CLI; admission, credential minting and catalog HTTP stay real. */
export function catalogAgentEnvironment({ root }: { root: string }, _optional = {}): { env: NodeJS.ProcessEnv; credentialFile: string; credentialObserver: string } {
  const bin = path.join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const credentialFile = path.join(root, "run-credential.json");
  const script = readFileSync(new URL("./fixtures/catalog-agent.cjs", import.meta.url), "utf8");
  writeFileSync(path.join(bin, "claude"), `#!${process.execPath}\n${script.replace('"CATALOG_CREDENTIAL_FILE"', JSON.stringify(credentialFile))}`, { mode: 0o700 });
  const credentialObserver = path.join(root, "observe-catalog-credential.mjs");
  const observer = readFileSync(new URL("./fixtures/observe-catalog-credential.mjs", import.meta.url), "utf8");
  writeFileSync(credentialObserver, observer.replace('"CATALOG_CREDENTIAL_FILE"', JSON.stringify(credentialFile)), { mode: 0o600 });
  return { env: { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` }, credentialFile, credentialObserver };
}

/** Persist the same staff-chat binding the real daemon verifies before exposing site tools. */
export async function startCatalogRun({ site, daemonUrl, daemonToken }: { site: BootedSite; daemonUrl: string; daemonToken: string }, _optional = {}): Promise<string> {
  const response = await fetch(`${site.baseUrl}/api/assistant/chats`, {
    method: "POST", headers: { cookie: site.cookie, "content-type": "application/json" },
    body: JSON.stringify({ firstMessage: "Find a data table component." }),
  });
  const text = await response.text();
  assert.equal(response.status, 201, text);
  const { conversation } = JSON.parse(text) as { conversation: { id: string } };
  const runId = randomUUID(), messageId = randomUUID();
  const principalId = await site.deps.ownerPrincipalId;
  const request = { agentId: "claude", contextRef: JSON.stringify({ prompt: "Find a data table component.",
    principalId, conversationId: conversation.id, assistantMessageId: messageId }) };
  assert.ok(await site.deps.chatRunLedger.durable!.accept({ runId, messageId, conversationId: conversation.id,
    principalId, workspaceId: site.deps.workspaceId, now: Date.now(), request }, {}));
  const started = await fetch(`${daemonUrl}/api/runs`, {
    method: "POST", headers: { authorization: `Bearer ${daemonToken}`, "x-tovu-principal-id": principalId, "content-type": "application/json" },
    body: JSON.stringify({ ...request, runId }),
  });
  assert.equal(started.status, 201, await started.text());
  return runId;
}

/** Read only the credential minted for the fake CLI's live run; never substitute the proxy token. */
export async function catalogRunCredential({ file }: { file: string }, _optional = {}): Promise<string> {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    try {
      const { token } = JSON.parse(readFileSync(file, "utf8")) as { token: unknown };
      assert.equal(typeof token, "string");
      assert.ok(token);
      return token as string;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await delay(50);
  }
  throw new Error("The fixture agent did not receive its run credential before the deadline.");
}
