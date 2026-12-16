/** `local_file_read`: a local owner chat reads a text file by absolute path; secrets stay unreachable. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { contributeLocalFileTools, LOCAL_FILE_READ_TOOL_ID, readLocalTextFile } from "../local-file-tool.js";

function fixtureHome(t: test.TestContext) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-localfile-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    fs.writeFileSync(path.join(home, rel), body);
    return path.join(home, rel);
  };
  return { home, write };
}

test("reads an allowed file outside any site root by absolute path, with line paging", t => {
  const { home, write } = fixtureHome(t);
  const file = write("notes/SKILL.md", ["one", "two", "three", "four"].join("\n"));
  const whole = readLocalTextFile({ path: file }, { homeDir: home });
  assert.equal(whole.content, "one\ntwo\nthree\nfour");
  assert.equal(whole.totalLines, 4);
  const page = readLocalTextFile({ path: file, offset: 2, limit: 2 }, { homeDir: home });
  assert.equal(page.content, "two\nthree");
  assert.equal(page.nextOffset, 4);
  assert.equal(readLocalTextFile({ path: "~/notes/SKILL.md" }, { homeDir: home }).content, whole.content);
});

test("refuses secrets by path, including a symlink that points into one", t => {
  const { home, write } = fixtureHome(t);
  const secrets = [".ssh/config", ".aws/credentials", ".config/gcloud/x.json", ".azure/t.json", ".gnupg/pubring.kbx",
    ".claude/.credentials.json", ".codex/auth.json", ".tovu/site-keys/a.hex", "app/.env", "app/.env.local", "k/site-key-1.hex"].map(rel => write(rel, "SECRET"));
  for (const file of secrets) assert.throws(() => readLocalTextFile({ path: file }, { homeDir: home }), /not allowed|cannot read/i, file);
  if (process.platform !== "win32") {
    const link = path.join(home, "innocent.txt");
    fs.symlinkSync(path.join(home, ".ssh", "config"), link);
    assert.throws(() => readLocalTextFile({ path: link }, { homeDir: home }), /not allowed|cannot read/i);
    const dirLink = path.join(home, "shortcut");
    fs.symlinkSync(path.join(home, ".codex"), dirLink);
    assert.throws(() => readLocalTextFile({ path: path.join(dirLink, "auth.json") }, { homeDir: home }), /not allowed|cannot read/i);
  }
});

test("refuses relative paths, directories, binary files and missing files in plain words", t => {
  const { home, write } = fixtureHome(t);
  write("bin.dat", "a\u0000b");
  assert.throws(() => readLocalTextFile({ path: "notes/a.md" }, { homeDir: home }), /absolute/i);
  assert.throws(() => readLocalTextFile({ path: home }, { homeDir: home }), /cannot read/i);
  assert.throws(() => readLocalTextFile({ path: path.join(home, "bin.dat") }, { homeDir: home }), /cannot read/i);
  assert.throws(() => readLocalTextFile({ path: path.join(home, "nope.md") }, { homeDir: home }), /cannot read/i);
});

test("the tool exists only on a local Tovu: a hosted runtime registers nothing", () => {
  const local = contributeLocalFileTools({ env: {} }).build({ ownerPrincipalId: Promise.resolve("owner") } as never, {} as never);
  assert.deepEqual(local.map(r => r.descriptor.id), [LOCAL_FILE_READ_TOOL_ID]);
  assert.equal(local[0]!.descriptor.sideEffects, "none");
  for (const env of [{ TOVU_HOSTED: "1" }, { TOVU_RUNTIME_MODE: "production" }, { TOVU_PUBLIC_URL: "https://x.tovu.dev" }]) {
    assert.deepEqual(contributeLocalFileTools({ env }).build({ ownerPrincipalId: Promise.resolve("owner") } as never, {} as never), []);
  }
});

test("only the site owner may call it", async t => {
  const { home, write } = fixtureHome(t);
  const file = write("a.md", "hi");
  const [registration] = contributeLocalFileTools({ env: {}, homeDir: home }).build({ ownerPrincipalId: Promise.resolve("owner") } as never, {} as never);
  const call = (id: string) => registration!.handler({ input: { path: file }, principal: { id }, run: { id: "r" }, tool: { id: LOCAL_FILE_READ_TOOL_ID } } as never);
  assert.equal(((await call("owner")) as { content: string }).content, "hi");
  await assert.rejects(() => call("someone-else"), /owner/i);
});
