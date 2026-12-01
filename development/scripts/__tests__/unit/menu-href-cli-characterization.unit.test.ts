import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

test("href CLI reports rejected legitimate links and local copies together before exiting 1", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "href-cli-mismatch-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "apps/demo"), { recursive: true });
  writeFileSync(path.join(root, "apps/demo/link.ts"), "const safeHref = () => '#';\n");
  // Simulate a dependency release that rejects legitimate links; the CLI itself remains real.
  const href = mock.module("@jini-ai/cms/navigation/href", { namedExports: {
    isAllowedHref: () => false, toAllowedHref: () => "#",
  } });
  t.after(() => href.restore());
  const argv = process.argv;
  t.after(() => { process.argv = argv; });
  process.argv = [process.execPath, path.resolve(import.meta.dirname, "../../check-menu-href-allowlist-sync.ts"), "--root", root];
  const errors: string[] = [];
  const logs: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  t.mock.method(console, "log", (message: string) => logs.push(message));
  const exited = new Error("fixture exit");
  t.mock.method(process, "exit", (code: number) => { assert.equal(code, 1); throw exited; });
  await assert.rejects(import("../../check-menu-href-allowlist-sync.ts"), error => error === exited);
  assert.deepEqual(logs, []);
  assert.deepEqual(errors.slice(0, 4), ["/quickstart", "#posts", "https://ok.example/x", "mailto:a@b.example"].map(link =>
    `  - ${JSON.stringify(link)} (expected accept=true): {"jini:isAllowedHref":false,"jini:toAllowedHref":false}`));
  assert.equal(errors.length, 7);
  assert.match(errors[4], /4 href\(s\) disagree with the expected outcome/);
  assert.equal(errors[5], "  - apps/demo/link.ts:1 declares its own safeHref");
  assert.match(errors[6], /a local safeHref is a second href standard/);
});
