import { afterEach, expect, it, vi } from "vitest";
import { defaultAdminExecutionCredentialPort } from "../admin-execution-credential-dependencies.hooks";
import { UNSET_ADMIN_EXECUTION_CREDENTIAL } from "@jini-ai/admin/shell/hooks/admin-execution-credential-port.hooks";

afterEach(() => vi.unstubAllGlobals());

it("the live credential port reads and saves through the authenticated API", async () => {
  const saved = { ...UNSET_ADMIN_EXECUTION_CREDENTIAL, isSet: true, masked: "••••tail" };
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/admin/v1/workspaces/workspace-local/assistant/execution-credential?");
    expect(init.credentials).toBe("same-origin");
    if (init.method === "GET") return new Response(JSON.stringify({ data: UNSET_ADMIN_EXECUTION_CREDENTIAL }));
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ apiKey: "test-key-tail" });
    return new Response(JSON.stringify({ data: saved }));
  });
  vi.stubGlobal("fetch", fetch);
  await expect(defaultAdminExecutionCredentialPort.loadAdminExecutionCredential()).resolves.toEqual(UNSET_ADMIN_EXECUTION_CREDENTIAL);
  await expect(defaultAdminExecutionCredentialPort.saveAdminExecutionCredential({ patch: { apiKey: "test-key-tail" } })).resolves.toEqual(saved);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("a settings save with a blank Max tokens asks the server to remove the limit; a set one is sent as is", async () => {
  const bodies: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ data: UNSET_ADMIN_EXECUTION_CREDENTIAL }));
  }));
  const settings = { protocol: "anthropic", providerId: "anthropic", baseUrl: "https://example.test", model: "m" };
  await defaultAdminExecutionCredentialPort.saveAdminExecutionCredential({ patch: settings });
  await defaultAdminExecutionCredentialPort.saveAdminExecutionCredential({ patch: { ...settings, maxTokens: 512 } });
  expect(bodies).toEqual([{ ...settings, maxTokens: 0 }, { ...settings, maxTokens: 512 }]);
});

it("a key save that also names the endpoint but no model leaves the limit alone", async () => {
  const bodies: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ data: UNSET_ADMIN_EXECUTION_CREDENTIAL }));
  }));
  const keySave = { apiKey: "test-key-tail", protocol: "anthropic", providerId: "anthropic", baseUrl: "https://example.test" };
  await defaultAdminExecutionCredentialPort.saveAdminExecutionCredential({ patch: keySave });
  expect(bodies).toEqual([keySave]);
});

it("moving an old browser key, which also names the model, leaves the limit alone", async () => {
  const bodies: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ data: UNSET_ADMIN_EXECUTION_CREDENTIAL }));
  }));
  const move = { apiKey: "test-key-tail", protocol: "anthropic", providerId: "anthropic", baseUrl: "https://example.test", model: "m" };
  await defaultAdminExecutionCredentialPort.saveAdminExecutionCredential({ patch: move });
  expect(bodies).toEqual([move]);
});
