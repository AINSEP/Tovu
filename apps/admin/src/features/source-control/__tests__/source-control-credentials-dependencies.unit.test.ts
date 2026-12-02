import { describe, expect, it, vi } from "vitest";

import type { AdminSourceControlCredentialSummary } from "@jini-ai/admin/source-control/api/source-control-api.types";

/**
 * @file Coverage for `source-control-credentials-dependencies.hooks.ts` (1/11 funcs) —
 * `defaultSourceControlCredentialsPort`'s four live `api.*` binds (including the create/update
 * `{ credential }` envelope unwrap) and `createFakeSourceControlCredentialsPort`'s four default
 * stubs. Same pattern as `security/hooks/__tests__/access-tokens-dependencies.unit.test.ts`'s
 * `sourceControl` block, which covers the identical shape on the Tier-1 Access Tokens port.
 */

const { listSourceControlProviders, listSourceControlCredentials, createSourceControlCredential, updateSourceControlCredential, deleteSourceControlCredential } = vi.hoisted(() => ({
  listSourceControlProviders: vi.fn(),
  listSourceControlCredentials: vi.fn(),
  createSourceControlCredential: vi.fn(),
  updateSourceControlCredential: vi.fn(),
  deleteSourceControlCredential: vi.fn(),
}));

vi.mock("@/features/source-control/source-control-host-ports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/source-control/source-control-host-ports")>();
  // Keep the canonical binding attached to the same API object while replacing its transport calls.
  Object.assign(actual.sourceControlApi, { listSourceControlProviders, listSourceControlCredentials, createSourceControlCredential, updateSourceControlCredential, deleteSourceControlCredential });
  return actual;
});

const { createFakeSourceControlCredentialsPort, defaultSourceControlCredentialsPort } = await import("../hooks/source-control-credentials-dependencies.hooks");

function credential(overrides: Partial<AdminSourceControlCredentialSummary> = {}): AdminSourceControlCredentialSummary {
  return {
    id: "sc-1",
    providerId: "github",
    label: "Org account",
    configured: true,
    isDefault: true,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("defaultSourceControlCredentialsPort", () => {
  it("listProviders delegates to api.listSourceControlProviders, returning the snapshot unchanged", async () => {
    const snapshot = { providers: [{ id: "github", label: "GitHub" }], switchedOff: [], refusals: [] };
    listSourceControlProviders.mockResolvedValue(snapshot);
    await expect(defaultSourceControlCredentialsPort.listProviders()).resolves.toEqual(snapshot);
  });

  it("listCredentials delegates to api.listSourceControlCredentials, returning the snapshot unchanged", async () => {
    const snapshot = { credentials: [credential()] };
    listSourceControlCredentials.mockResolvedValue(snapshot);
    await expect(defaultSourceControlCredentialsPort.listCredentials()).resolves.toEqual(snapshot);
    expect(listSourceControlCredentials).toHaveBeenCalledWith();
  });

  it("createCredential forwards input to api.createSourceControlCredential and unwraps the { credential } envelope", async () => {
    const c = credential({ id: "sc-2", label: "Fork account" });
    createSourceControlCredential.mockResolvedValue({ credential: c });
    const input = { label: "Fork account", connection: { providerId: "github" as const, token: "ghp_y" } };
    await expect(defaultSourceControlCredentialsPort.createCredential(input)).resolves.toEqual(c);
    expect(createSourceControlCredential).toHaveBeenCalledWith(input);
  });

  it("updateCredential forwards id + input to api.updateSourceControlCredential and unwraps the envelope", async () => {
    const c = credential({ label: "Renamed" });
    updateSourceControlCredential.mockResolvedValue({ credential: c });
    await expect(defaultSourceControlCredentialsPort.updateCredential({ id: "sc-1", input: { label: "Renamed" } })).resolves.toEqual(c);
    expect(updateSourceControlCredential).toHaveBeenCalledWith({ id: "sc-1", input: { label: "Renamed" } });
  });

  it("deleteCredential forwards id to api.deleteSourceControlCredential", async () => {
    deleteSourceControlCredential.mockResolvedValue(undefined);
    await expect(defaultSourceControlCredentialsPort.deleteCredential({ id: "sc-1" })).resolves.toBeUndefined();
    expect(deleteSourceControlCredential).toHaveBeenCalledWith({ id: "sc-1" });
  });
});

describe("createFakeSourceControlCredentialsPort — defaults", () => {
  it("listProviders defaults to no hosts — the admin names none of its own", async () => {
    await expect(createFakeSourceControlCredentialsPort().listProviders()).resolves.toEqual({ providers: [], switchedOff: [], refusals: [] });
  });

  it("listCredentials defaults to an empty snapshot, never a fabricated row", async () => {
    const port = createFakeSourceControlCredentialsPort();
    await expect(port.listCredentials()).resolves.toEqual({ credentials: [] });
  });

  it("create/update reject with a named 'not stubbed for this test' error", async () => {
    const port = createFakeSourceControlCredentialsPort();
    await expect(port.createCredential({ label: "x", connection: { providerId: "github", token: "t" } })).rejects.toThrow("createCredential not stubbed for this test");
    await expect(port.updateCredential({ id: "id", input: {} })).rejects.toThrow("updateCredential not stubbed for this test");
  });

  it("deleteCredential defaults to a safe idempotent resolve, never throwing", async () => {
    const port = createFakeSourceControlCredentialsPort();
    await expect(port.deleteCredential({ id: "id" })).resolves.toBeUndefined();
  });

  it("an override wins over each default", async () => {
    const port = createFakeSourceControlCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [credential()] }),
    });
    await expect(port.listCredentials()).resolves.toMatchObject({ credentials: [{ id: "sc-1" }] });
  });
});
