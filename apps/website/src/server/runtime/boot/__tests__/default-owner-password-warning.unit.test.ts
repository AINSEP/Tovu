import assert from "node:assert/strict";
import test from "node:test";

import { warnOnStoredDefaultOwnerPassword, type OwnerPasswordDeps } from "../default-owner-password-warning.js";

const server = { TOVU_RUNTIME_MODE: "production" };

/** A site whose stored owner hash stands for `stored`. */
function site(stored: string, overrides: Partial<OwnerPasswordDeps> = {}): OwnerPasswordDeps {
  return {
    workspaceId: "workspace", identityReady: Promise.resolve(), ownerPrincipalId: Promise.resolve("owner"),
    userRepo: { findByPrincipalId: async () => ({ passwordHash: stored }) },
    passwordHasher: { verify: async ({ password, hash }: { password: string; hash: string }) => password === hash },
    ...overrides,
  } as unknown as OwnerPasswordDeps;
}

async function warnings(deps: OwnerPasswordDeps, env: Record<string, string>): Promise<string[]> {
  const lines: string[] = [];
  await warnOnStoredDefaultOwnerPassword({ deps }, { env, log: (line) => lines.push(line) });
  return lines;
}

test("a hosted production site still on the starter password is warned, whatever the variable says", async () => {
  const lines = await warnings(site("tovu-dev"), { ...server, TOVU_ADMIN_PASSWORD: "a-different-password" });
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /\(default-owner-password\): The owner account still uses the public starter password\./);
});

test("a password changed in Admin stops the warning even with the variable unset", async () => {
  assert.deepEqual(await warnings(site("changed-in-admin"), server), []);
});

test("local mode and the desktop app never check", async () => {
  const unread = site("tovu-dev", { userRepo: { findByPrincipalId: () => { throw new Error("read"); } } } as never);
  assert.deepEqual(await warnings(unread, {}), []);
  assert.deepEqual(await warnings(unread, { ...server, ELECTRON_RUN_AS_NODE: "1" }), []);
});

test("a failed check is reported and does not stop the boot", async () => {
  const failing = site("tovu-dev", { userRepo: { findByPrincipalId: async () => { throw new Error("database closed"); } } } as never);
  assert.match((await warnings(failing, server))[0]!, /could not check.*database closed.*Boot continues/);
});
