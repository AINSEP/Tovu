import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "@playwright/test";
import { listSites } from "../desktop/catalog.js";

test("the desktop fixture propagates catalog failures before callers use array methods", async () => {
  const reply = { kind: "desktop-failure", code: "PROJECT_CATALOG_FAILED", errorId: "ERR-1234-5678-ABCD-0001" };
  const page = { evaluate: async () => reply } as unknown as Page;
  await assert.rejects(listSites(page), { code: reply.code, message: /Reference ERR-1234-5678-ABCD-0001/ });
});

test("the desktop fixture returns lists and rejects malformed catalog replies", async () => {
  const records = [{ id: "site" }];
  const page = { evaluate: async () => records } as unknown as Page;
  assert.deepEqual(await listSites(page), records);
  const malformed = { evaluate: async () => ({}) } as unknown as Page;
  await assert.rejects(listSites(malformed), /Invalid site catalog reply/);
});
