import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { ensureDesktopTerms } from "./desktop-terms.ts";

const terms = { version: "edition-1", url: "https://example.com/terms/edition-1" };

async function fixture(t: TestContext) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "desktop-agreement-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { policyPath: path.join(dir, "policy.json"), receiptPath: path.join(dir, "receipt.json") };
}

const unexpectedChoice = async (): Promise<never> => assert.fail("The dialog should remain closed");

test("a build without a legal policy launches without a prompt or receipt", async (t) => {
  const files = await fixture(t);
  assert.equal(await ensureDesktopTerms({ ...files, ports: { choose: unexpectedChoice, open: unexpectedChoice } }), true);
  await assert.rejects(readFile(files.receiptPath), { code: "ENOENT" });
});

test("reading leaves acceptance pending, and declining leaves the launch blocked", async (t) => {
  const files = await fixture(t);
  await writeFile(files.policyPath, JSON.stringify(terms));
  const choices = ["read", "quit"] as const;
  const opened: string[] = [];
  let attempts = 0;
  const accepted = await ensureDesktopTerms({
    ...files,
    ports: {
      choose: async () => {
        await assert.rejects(readFile(files.receiptPath), { code: "ENOENT" });
        const choice = choices[attempts++];
        assert.ok(choice);
        return choice;
      },
      open: async ({ url }) => { opened.push(url); },
    },
  });
  assert.equal(accepted, false);
  assert.equal(attempts, 2);
  assert.deepEqual(opened, [terms.url]);
  await assert.rejects(readFile(files.receiptPath), { code: "ENOENT" });
});

test("Agree persists the exact edition and the next launch prompts only for changed terms", async (t) => {
  const files = await fixture(t);
  await writeFile(files.policyPath, JSON.stringify(terms));
  assert.equal(await ensureDesktopTerms({ ...files, ports: { choose: async () => "agree", open: unexpectedChoice } }), true);
  assert.deepEqual(JSON.parse(await readFile(files.receiptPath, "utf8")), terms);
  assert.equal(await ensureDesktopTerms({ ...files, ports: { choose: unexpectedChoice, open: unexpectedChoice } }), true);

  const revision = { ...terms, version: "edition-2" };
  await writeFile(files.policyPath, JSON.stringify(revision));
  const choose = async (shown: typeof terms) => { assert.deepEqual(shown, revision); return "quit" as const; };
  assert.equal(await ensureDesktopTerms({ ...files, ports: { choose, open: unexpectedChoice } }), false);
  assert.deepEqual(JSON.parse(await readFile(files.receiptPath, "utf8")), terms);
});

test("a malformed receipt is repaired by an explicit agreement", async (t) => {
  const files = await fixture(t);
  await writeFile(files.policyPath, JSON.stringify(terms));
  await writeFile(files.receiptPath, "{");
  assert.equal(await ensureDesktopTerms({ ...files, ports: { choose: async () => "agree", open: unexpectedChoice } }), true);
  assert.deepEqual(JSON.parse(await readFile(files.receiptPath, "utf8")), terms);
});

test("an invalid document address blocks boot before reading or offering acceptance", async (t) => {
  const files = await fixture(t);
  await writeFile(files.policyPath, JSON.stringify({ ...terms, url: "file:///terms.html" }));
  await assert.rejects(ensureDesktopTerms({ ...files, ports: { choose: unexpectedChoice, open: unexpectedChoice } }), /HTTPS address/);
});
