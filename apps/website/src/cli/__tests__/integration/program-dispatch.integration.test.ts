import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { isDeepStrictEqual } from "node:util";

import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";

const CLI_MAIN = path.resolve(import.meta.dirname, "../../main.ts");

/** Each CLI process owns its home, desktop profile and coverage output. */
function cliFixture({ t }: { t: TestContext }, _options: Record<string, never> = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-program-dispatch-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const profile = path.join(home, "profile");
  fs.mkdirSync(path.join(home, "Documents"));
  fs.mkdirSync(profile);
  const env: NodeJS.ProcessEnv = {
    ...childProcessCoverageEnv(path.join(home, "child-coverage")),
    HOME: home, USERPROFILE: home, TOVU_DESKTOP_USER_DATA_DIR: profile,
    APPDATA: path.join(home, "Roaming"), XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_DATA_HOME: path.join(home, "data"), TOVU_SITES_HOME: undefined, TOVU_SITE_ROOTS: undefined,
  };
  return { home, profile, env };
}

/** Async spawn lets the fixture HTTP server answer while the real command runs. */
function runCli(
  { args, env }: { args: string[]; env: NodeJS.ProcessEnv },
  { input = "" }: { input?: string } = {},
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", CLI_MAIN, ...args], {
      env, timeout: 30_000, killSignal: "SIGKILL", stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.on("close", (status, signal) => {
      if (signal) reject(new Error(`CLI terminated by ${signal}: ${stderr}`));
      else resolve({ status, stdout, stderr });
    });
    child.stdin.end(input);
  });
}

function writeSite({ dir, siteId }: { dir: string; siteId: string }, _options: Record<string, never> = {}): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name: "Display name survives", domain: null, port: null }));
  fs.writeFileSync(path.join(dir, ".site-meta.json"), JSON.stringify({ siteId, templateId: "blank", templateVersion: "1", schemaVersion: 0, schemaTag: "test", createdAt: "2026-11-29" }));
  fs.writeFileSync(path.join(dir, "owner-content.txt"), "preserve these bytes");
}

for (const extraProfile of [false, true]) {
  test(`sites move-home relocates the site and ${extraProfile ? "both desktop catalogs with --projects-path" : "the default desktop catalog without --projects-path"}`, async (t) => {
    const f = cliFixture({ t });
    const dir = path.join(f.home, "Documents", "Tovu", "sites", "selected-site");
    const to = path.join(f.home, "Documents", "Tovu", "selected-site");
    writeSite({ dir, siteId: "dispatch-move-id" });
    const otherDir = path.join(path.dirname(dir), "other-site");
    writeSite({ dir: otherDir, siteId: "untouched-id" });
    const originalConfig = fs.readFileSync(path.join(dir, "config.json"), "utf8");
    const originalMeta = fs.readFileSync(path.join(dir, ".site-meta.json"), "utf8");
    const catalog = { projects: [{ siteDir: dir, createdAt: "2026-11-29", name: "Desktop alias" }], dismissed: [dir, otherDir] };
    const defaultPath = path.join(f.profile, "desktop-projects.json");
    const extraPath = path.join(f.home, "extra-projects.json");
    fs.writeFileSync(defaultPath, JSON.stringify(catalog));
    fs.writeFileSync(extraPath, JSON.stringify(catalog));
    const args = ["sites", "move-home", dir, ...(extraProfile ? ["--projects-path", extraPath] : [])];
    const result = await runCli({ args, env: f.env });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${JSON.stringify({ to })}\n`);
    assert.equal(fs.existsSync(dir), false);
    assert.equal(fs.readFileSync(path.join(to, "owner-content.txt"), "utf8"), "preserve these bytes");
    assert.equal(fs.readFileSync(path.join(to, "config.json"), "utf8"), originalConfig);
    assert.equal(fs.readFileSync(path.join(to, ".site-meta.json"), "utf8"), originalMeta);
    assert.equal(fs.readFileSync(path.join(otherDir, "owner-content.txt"), "utf8"), "preserve these bytes");
    const updated = { projects: [{ siteDir: to, createdAt: "2026-11-29", name: "Desktop alias" }], dismissed: [to, otherDir] };
    assert.deepEqual(JSON.parse(fs.readFileSync(defaultPath, "utf8")), updated);
    assert.deepEqual(JSON.parse(fs.readFileSync(extraPath, "utf8")), extraProfile ? updated : catalog);
  });
}

test("import dispatch posts stdin to the selected workspace and prints the server reply with an absolute setup URL", async (t) => {
  const f = cliFixture({ t });
  const seen: Array<{ method?: string; url?: string; authorization?: string; body: unknown }> = [];
  const expectedBody = { url: "https://share.example/site.tovu.zip", displayName: "Imported display name", requestId: "dispatch-request" };
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8").on("data", (chunk: string) => { body += chunk; });
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, authorization: req.headers.authorization, body: JSON.parse(body) });
      const accepted = req.method === "POST" && req.url === "/api/admin/v1/workspaces/ws%20%2Fselected/site-imports"
        && req.headers.authorization === "Bearer dispatch-key" && isDeepStrictEqual(JSON.parse(body), expectedBody);
      res.writeHead(accepted ? 200 : 400, { "content-type": "application/json" });
      res.end(JSON.stringify(accepted ? { importId: "import-dispatch", setupUrl: "/owner/setup?request=dispatch" } : { error: "wrong request" }));
    });
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const result = await runCli({ args: ["import", "--server", origin, "--workspace", "ws /selected"], env: f.env }, {
    input: JSON.stringify({ authorization: "Bearer dispatch-key", ...expectedBody }) + "\n",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, JSON.stringify({ importId: "import-dispatch", setupUrl: origin + "/owner/setup?request=dispatch" }) + "\n");
  assert.deepEqual(seen, [{ method: "POST", url: "/api/admin/v1/workspaces/ws%20%2Fselected/site-imports", authorization: "Bearer dispatch-key", body: expectedBody }]);
  assert.equal(result.stdout.includes("dispatch-key"), false);
});

// These are literal public invocations: deriving them from OWNER_STORE_ACTIONS would hide a removed command.
for (const action of ["status", "list", "delete", "import", "disconnect"]) {
  test(`owner-store ${action} dispatch preserves its action in a private invalid-input reply`, async (t) => {
    const f = cliFixture({ t });
    const secret = "private-dispatch-canary";
    const result = await runCli({ args: ["owner-store", action, "--json"], env: f.env }, { input: `{"secret":"${secret}"` });
    assert.equal(result.status, 1);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, JSON.stringify({ version: 1, ok: false, action, error: { code: "invalid-input", message: "Provide a valid owner-store JSON request on stdin." } }) + "\n");
    assert.equal(result.stdout.includes(secret), false);
    assert.deepEqual(fs.readdirSync(f.profile), []);
  });
}

test("reset-owner dispatch reports a missing-site failure without exposing the environment password", async (t) => {
  const f = cliFixture({ t });
  const dir = path.join(f.home, "missing-selected-site");
  const password = "private-dispatch-password-12345";
  const result = await runCli({ args: ["reset-owner", dir], env: { ...f.env, TOVU_ADMIN_RESET_PASSWORD: password, TOVU_ADMIN_RESET_USERNAME: undefined } });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^tovu: INTERNAL: The owner password could not be reset\./);
  assert.match(result.stderr, /The site directory does not exist/);
  assert.equal(result.stderr.includes(password), false);
  assert.equal(fs.existsSync(dir), false);
});
