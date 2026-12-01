/** Owner spec cov1: process/filesystem ports test orchestration without running tests or git. */
import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { buildTestCommand, collectChanged, parseCli, runCoverageChanged, type CoveragePorts } from "../coverage-changed.js";

const repo = "/repo", source = "apps/website/src/rules.ts", covering = "apps/website/src/__tests__/rules.test.ts";
const gate = "development/scripts/run-gated.mjs";
const common = "development/scripts/coverage-changed-rules.md";
function harness(options: { red?: boolean; malformed?: boolean; missingSource?: boolean; contaminated?: boolean } = {}) {
  const storage = new Map<string, string>([
    [path.join(repo, source), "export function choose() { return 1; }"],
    [path.join(repo, covering), "import '../rules.js'; import 'node:test';"],
    [path.join(repo, gate), "gate"], [path.join(repo, common), "## Hard rules (owner)\n- Do NOT run tests.\n"],
  ]);
  if (options.missingSource) storage.delete(path.join(repo, source));
  let directory = 0;
  const commands: ReturnType<typeof buildTestCommand>[] = [];
  const gitCalls: string[][] = [];
  const printed: string[] = [];
  const ports: CoveragePorts = {
    readText: ({ file }) => { if (!storage.has(file)) throw new Error(`ENOENT ${file}`); return storage.get(file)!; },
    isFile: ({ file }) => storage.has(file),
    writeText: ({ file, text }) => { storage.set(file, text); },
    makeDirectory: () => {},
    freshDirectory: ({ prefix }) => `${prefix}${++directory}`,
    git: ({ args }) => { gitCalls.push([...args]); return args[0] === "diff" ? `M\0${source}\0` : args[0] === "ls-files" && args.includes("--others") ? "development/scripts/new.ts\0" : args[0] === "ls-files" ? [...storage.keys()].filter((file) => file.startsWith(`${repo}/`) && /\.[cm]?[jt]sx?$/.test(file)).map((file) => path.relative(repo, file)).join("\0") + "\0" : "sha\n"; },
    run: ({ command }) => {
      commands.push(command);
      const helper = options.contaminated ? "__export" : "choose";
      storage.set(command.lcov, options.malformed ? "SF:broken.ts\n" : `SF:${path.join(repo, source)}\nFN:1,${helper}\nFNDA:1,${helper}\nFNF:1\nFNH:1\nDA:1,1\nLF:1\nLH:1\nend_of_record\n`);
      storage.set(command.log, options.red ? "# tests 1\n# pass 0\n# fail 1\n" : "# tests 1\n# pass 1\n# fail 0\n");
      if (command.resultFile) storage.set(command.resultFile, JSON.stringify({ numTotalTests: 1, success: !options.red }));
      return { status: options.red ? 1 : 0, signal: null };
    },
    print: ({ text }) => { printed.push(text); },
  };
  return { storage, commands, ports, gitCalls, printed };
}

test("CLI enforces input, out and bounded cap with no ambiguous extras", () => {
  assert.deepEqual(parseCli({ args: ["HEAD~2", "--out", "out", "--max-tests", "3"] }), { input: "HEAD~2", out: "out", cap: 3 });
  assert.deepEqual(parseCli({ args: ["HEAD", "--max-tests", "2", "--max-total-tests", "5"] }), { input: "HEAD", cap: 2, totalCap: 5 });
  for (const args of [[], ["HEAD", "--out"], ["HEAD", "--max-tests", "0"], ["HEAD", "--max-total-tests", "0"], ["HEAD", "--max-total-tests", "2001"], ["HEAD", "--all"], ["--help"]]) assert.throws(() => parseCli({ args }));
});

test("git changed set uses NUL lists and combines ref diff and untracked paths", () => {
  const h = harness();
  const input = collectChanged({ repo, input: "HEAD", ports: h.ports });
  assert.deepEqual(input.paths, [source, "development/scripts/new.ts"]);
  assert.ok(h.gitCalls.some((args) => args[0] === "diff" && args.includes("--name-status") && args.includes("--no-renames") && args.includes("-z")));
  assert.ok(h.gitCalls.some((args) => args.includes("--others") && args.includes("--exclude-standard")));
});

test("job report supplies its own source set and tests, without adding unrelated working-tree changes", () => {
  const h = harness();
  h.storage.set("/repo/job.md", `TESTS TO RUN:\n${covering}\nCHANGED FILES:\n${source}\n`);
  const input = collectChanged({ repo, input: "job.md", ports: h.ports });
  assert.deepEqual(input.paths, [source]);
  assert.deepEqual(input.reportedTests, [covering]);
  assert.equal(h.gitCalls.length, 0);
});

test("every command is gated, exact-file scoped, password UNSET, and desktop runners match passes", () => {
  const make = (runner: "node" | "admin" | "desktop-node" | "desktop-tsx", tests: string[]) => buildTestCommand({ repo, runner, tests, changed: [source], directory: "/out/run", id: runner });
  const node = make("node", [covering]);
  assert.equal(node.executable, "env");
  assert.ok(node.args.includes("-u") && node.args.includes("TOVU_ADMIN_PASSWORD"));
  assert.ok(node.args.includes(path.join(repo, gate)));
  assert.equal(node.args[node.args.indexOf(path.join(repo, gate)) - 1], process.execPath);
  assert.ok(node.args.includes("--experimental-test-coverage"));
  assert.ok(node.args.includes("--test-concurrency=1"));
  assert.ok(node.args.some((arg) => arg.startsWith("TSX_TSCONFIG_PATH=")));
  assert.equal(node.args.at(-1), covering);
  assert.ok(make("admin", ["apps/admin/src/a.test.tsx"]).args.includes("src/a.test.tsx"));
  assert.ok(make("admin", ["apps/admin/src/a.test.tsx"]).configText!.includes('"include": [\n    "src/a.test.tsx"'));
  const desktop = make("desktop-node", ["apps/desktop/src/main.test.ts"]);
  assert.equal(desktop.cwd, "/repo/apps/desktop");
  assert.ok(!desktop.args.includes("tsx"));
  assert.ok(desktop.args.includes("--experimental-test-module-mocks"));
  assert.ok(make("desktop-tsx", ["apps/desktop/src/renderer/a.test.ts"]).args.includes("tsx"));
  assert.throws(() => make("node", []), /scoped|empty/);
  assert.throws(() => make("node", ["apps/website/src/**"]), /exact|test file/);
});

test("orchestrator uses only fresh artifacts and emits markdown, JSON and rules-appended prompt", () => {
  const h = harness();
  // Report isolates this test from the synthetic untracked path above.
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
  h.storage.set("/out/report.json", "STALE");
  const result = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(result.exitCode, 0);
  assert.equal(h.commands.length, 1); // Singleton aggregate doubles as provenance probe.
  assert.ok(h.commands[0]!.lcov.startsWith("/out/run-1/"));
  const json = JSON.parse(h.storage.get("/out/report.json")!);
  assert.equal(json.rows[0].line, 100);
  assert.deepEqual(json.rows[0].loadedBy, [covering]);
  assert.match(h.storage.get("/out/fix-prompt.md")!, /Do NOT run tests/);
  assert.match(h.storage.get("/out/fix-prompt.md")!, /## Hard rules \(owner\)/);
  assert.match(h.storage.get("/out/report.md")!, /Open-source reuse/);
  assert.match(h.printed.join("\n"), /rules\.test\.ts — report TESTS TO RUN/);
  assert.match(h.storage.get("/out/report.md")!, /rules\.test\.ts — report TESTS TO RUN/);
});

test("coverage needs only versioned gate inputs and appends their rules without local artifacts", () => {
  const h = harness();
  assert.equal([...h.storage.keys()].some((file) => file.includes(".local-artifacts")), false);
  h.storage.set(path.join(repo, common), "## Hard rules\nVersioned coverage policy. Do NOT run tests.");
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
  const result = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(result.exitCode, 0);
  assert.equal(h.commands.length, 1);
  assert.match(h.storage.get("/out/fix-prompt.md")!, /Versioned coverage policy/);
  assert.ok(h.commands[0]!.args.includes(path.join(repo, gate)));
});

test("red tests mark all coverage not evidence and exit 1; malformed/integrity failures exit 2", () => {
  for (const options of [{ red: true }, { malformed: true }, { contaminated: true }]) {
    const h = harness(options);
    h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
    const result = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
    assert.equal(result.exitCode, options.red ? 1 : 2);
    assert.equal(JSON.parse(h.storage.get("/out/report.json")!).evidence, false);
    assert.match(h.storage.get("/out/report.md")!, /NOT EVIDENCE/);
    assert.notEqual(result.report.rows[0]!.triage.label, "refactor-candidate");
  }
});

test("cov2 failing executed coverage cannot recommend a static refactor", () => {
  const h = harness({ red: true });
  h.storage.set(path.join(repo, source), "export function choose() { fetch('/api'); return 1; }");
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
  const result = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(result.exitCode, 1);
  assert.equal(result.report.rows[0]!.status, "MEASURED");
  assert.equal(result.report.rows[0]!.triage.label, "needs-run");
  assert.doesNotMatch(h.storage.get("/out/report.md")!, /refactor-candidate/);
  assert.doesNotMatch(h.storage.get("/out/fix-prompt.md")!, /Fix the measured gaps/);
});

test("cov2 unrun changed source is unknown without invoking an unscoped runner", () => {
  const h = harness();
  h.storage.set("/repo/job.md", "CHANGED FILES:\ndevelopment/scripts/no-test.ts\nTESTS TO RUN:\n");
  h.storage.set("/repo/development/scripts/no-test.ts", "export const untested = 1;");
  const result = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(result.exitCode, 1);
  assert.equal(h.commands.length, 0);
  const row = JSON.parse(h.storage.get("/out/report.json")!).rows[0];
  assert.equal(row.status, "NOT RUN");
  assert.equal(row.line, null);
  assert.match(h.storage.get("/out/report.md")!.split("\n")[0]!, /no tests ran: no eligible tests selected/);
  assert.equal(row.triage.label, "needs-run");
});

test("test-only reports still run the reported test without broadening the source coverage scope", () => {
  const h = harness({ red: true });
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${covering}\nTESTS TO RUN:\n${covering}\n`);
  const result = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(result.report.rows.length, 0);
  assert.equal(h.commands.length, 1);
  assert.ok(h.commands[0]!.args.includes("--test-coverage-include=**/__no_changed_source_files__/**"));
  assert.equal(result.exitCode, 1);
});

test("admin orchestration writes an exact whitelist config and rejects mocked-only module coverage", () => {
  const h = harness();
  const adminSource = "apps/admin/src/lib/client.ts", adminTest = "apps/admin/src/lib/__tests__/client.test.ts";
  h.storage.set(path.join(repo, adminSource), "export function request() { return fetch('/api'); }");
  h.storage.set(path.join(repo, adminTest), "import '../client.js'; vi.mock('../client.js');");
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${adminSource}\nTESTS TO RUN:\n${adminTest}\n`);
  const fakeRun = h.ports.run;
  h.ports.run = (required) => {
    const result = fakeRun(required);
    h.storage.set(required.command.lcov, `SF:src/lib/client.ts\nFN:1,request\nFNDA:0,request\nFNF:1\nFNH:0\nDA:1,0\nLF:1\nLH:0\nend_of_record\n`);
    return result;
  };
  const result = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(result.exitCode, 1);
  assert.equal(result.report.rows[0]!.status, "NOT LOADED");
  assert.deepEqual(result.report.rows[0]!.loadedBy, []);
  const command = h.commands[0]!;
  assert.equal(command.cwd, "/repo/apps/admin");
  assert.ok(h.storage.has(command.configFile!));
  assert.match(h.storage.get(command.configFile!)!, /reportOnFailure/);
});

test("multiple tests get singleton provenance and one authoritative aggregate, never a branch union across probes", () => {
  const h = harness();
  const second = "apps/website/src/__tests__/other.test.ts";
  h.storage.set(path.join(repo, second), "import '../rules.js'; import 'node:test';");
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n${second}\n`);
  const nativeFake = h.ports.run;
  let active = 0;
  h.ports.run = (required) => {
    assert.equal(active++, 0);
    const result = nativeFake(required);
    if (required.command.lcov.includes("probe")) {
      const text = h.storage.get(required.command.lcov)!;
      const position = required.command.lcov.includes("01") ? "3,4" : "9,7";
      h.storage.set(required.command.lcov, text.replace("end_of_record", `BRDA:${position},0,1\nBRDA:${position},1,0\nBRF:2\nBRH:1\nend_of_record`));
    }
    active--;
    return result;
  };
  const result = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(result.exitCode, 0);
  assert.equal(h.commands.length, 3);
  assert.deepEqual(result.report.rows[0]!.loadedBy, [second, covering].sort());
  assert.equal(result.report.rows[0]!.line, 100); // Aggregate result wins, not probe results.
  assert.equal(result.report.rows[0]!.branch, 100);
  assert.deepEqual(result.report.runs.map((run) => run.role), ["provenance", "provenance", "aggregate"]);
});

test("source changes and zero executed tests produce reviewable tool-error reports", () => {
  for (const mode of ["change", "zero"] as const) {
    const h = harness();
    h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
    const fakeRun = h.ports.run;
    h.ports.run = (required) => {
      const result = fakeRun(required);
      if (mode === "change") h.storage.set(path.join(repo, source), "export const changed = true;");
      if (mode === "zero") h.storage.set(required.command.log, "# tests 0\n# pass 0\n# fail 0\n");
      return result;
    };
    const result = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
    assert.equal(result.exitCode, 2);
    assert.equal(result.report.rows.length, 1);
    assert.equal(result.report.evidence, false);
    assert.ok(h.storage.has("/out/fix-prompt.md"));
    if (mode === "zero") {
      assert.equal(result.report.rows[0]!.status, "NOT RUN");
      assert.equal(result.report.rows[0]!.line, null);
      assert.match(h.storage.get("/out/report.md")!.split("\n")[0]!, /no tests ran:.*no executed tests/);
    }
  }
});

test("cov2 report deletion and missing non-deleted warning do not block remaining measurement", () => {
  for (const marker of [" (deleted)", ""] as const) {
    const h = harness();
    const absent = "apps/website/src/features/media/created-by.ts";
    h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\n${absent}${marker}\nTESTS TO RUN:\n${covering}\n`);
    const result = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
    assert.equal(result.exitCode, 0);
    assert.equal(h.commands.length, 1);
    assert.deepEqual(result.report.toolErrors, []);
    assert.deepEqual(result.report.files, [source]);
    assert.equal(result.report.overall.fileCount, 1);
    const row = result.report.rows.find((row) => row.file === absent)!;
    assert.equal(row.status, marker ? "DELETED" : "MISSING");
    assert.equal(row.line, null);
    assert.equal(row.triage.label, "not-measured");
    assert.equal(row.warnings.length, marker ? 0 : 1);
    assert.equal(result.report.rows.find((row) => row.file === source)!.line, 100);
    assert.ok(!h.commands[0]!.args.some((arg) => arg.includes(`include=${absent}`)));
  }
});

test("cov2 git D status is preserved; a missing M path is a warning rather than inferred deletion", () => {
  const h = harness(), deleted = "apps/website/src/deleted.ts", missing = "apps/website/src/missing.ts";
  const originalGit = h.ports.git;
  h.ports.git = (required) => required.args[0] === "diff" ? `D\0${deleted}\0M\0${missing}\0M\0${source}\0` : originalGit(required);
  assert.deepEqual(collectChanged({ repo, input: "HEAD", ports: h.ports }).deleted, [deleted]);
  const result = runCoverageChanged({ repo, input: "HEAD", out: "/out", ports: h.ports });
  assert.equal(result.exitCode, 0);
  assert.equal(result.report.rows.find((row) => row.file === deleted)!.status, "DELETED");
  assert.equal(result.report.rows.find((row) => row.file === missing)!.status, "MISSING");
  assert.equal(h.commands.length, 1);
});

test("cov2 existing ignored reported tests cannot be injected into the git inventory", () => {
  const h = harness(), ignored = "apps/website/src/ignored.test.ts";
  h.storage.set(path.join(repo, ignored), "import './rules.js';");
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${ignored}\n`);
  const originalGit = h.ports.git;
  h.ports.git = (required) => originalGit(required).replace(`${ignored}\0`, "");
  const result = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.ok(!result.report.selectedTests.includes(ignored));
  assert.equal(h.commands.length, 0);
  assert.equal(result.report.rows[0]!.status, "NOT RUN");
  assert.equal(result.report.rows[0]!.line, null);
  assert.equal(result.report.rows[0]!.triage.label, "needs-run");
  assert.match(h.storage.get("/out/report.md")!.split("\n")[0]!, /no tests ran:.*git inventory/);
  assert.match(h.storage.get("/out/report.md")!, /report|own directory/);
});

test("a gate exit 0 cannot conceal a failed TAP summary", () => {
  const h = harness();
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
  const fakeRun = h.ports.run;
  h.ports.run = (required) => {
    const result = fakeRun(required);
    h.storage.set(required.command.log, "# tests 1\n# pass 0\n# fail 1\n");
    return result;
  };
  const result = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(result.exitCode, 1);
  assert.equal(result.report.evidence, false);
  assert.deepEqual(result.report.rows[0]!.loadedBy, []);
});

test("CLI accepts exact cap limits and rejects fractional, excessive, unknown and option-like values", () => {
  assert.deepEqual(parseCli({ args: ["HEAD", "--max-tests", "1", "--max-total-tests", "1"] }), { input: "HEAD", cap: 1, totalCap: 1 });
  assert.deepEqual(parseCli({ args: ["HEAD", "--max-tests", "200", "--max-total-tests", "2000"] }), { input: "HEAD", cap: 200, totalCap: 2000 });
  for (const value of ["1.5", "201", "NaN"]) {
    assert.throws(() => parseCli({ args: ["HEAD", "--max-tests", value] }), { name: "Error", message: /invalid test cap$/ });
  }
  for (const value of ["1.5", "2001", "NaN"]) {
    assert.throws(() => parseCli({ args: ["HEAD", "--max-total-tests", value] }), { name: "Error", message: /invalid total test cap$/ });
  }
  for (const args of [["HEAD", "--unknown", "out"], ["HEAD", "--out", "--other"]]) {
    assert.throws(() => parseCli({ args }), { name: "Error", message: /^usage: coverage-changed\.sh/ });
  }
});

test("changed-file collection refuses missing reports, option injection and incomplete git records", () => {
  const h = harness();
  for (const input of ["missing.md", "--all"]) {
    assert.throws(() => collectChanged({ repo, input, ports: h.ports }), { name: "Error", message: `Missing report or invalid git ref: ${input}` });
  }
  assert.deepEqual(h.gitCalls, []);
  const original = h.ports.git;
  for (const output of ["R100\0old.ts\0new.ts\0", "M\0"]) {
    h.ports.git = required => required.args[0] === "diff" ? output : original(required);
    assert.throws(() => collectChanged({ repo, input: "HEAD", ports: h.ports }), { name: "Error", message: "Malformed git name-status result" });
  }
});

test("exact command validation rejects glob-bearing paths and nonpositive or fractional timeouts", () => {
  const args = { repo, runner: "node" as const, tests: [covering], changed: [source], directory: "/out", id: "bounded" };
  for (const file of ["apps/website/src/a[1].test.ts", "-unsafe.test.ts", "apps/website/src/a.ts"]) {
    assert.throws(() => buildTestCommand({ ...args, tests: [file] }), { name: "Error", message: "Every test command requires exact test file paths" });
  }
  assert.throws(() => buildTestCommand({ ...args, changed: ["apps/website/src/[scope].ts"] }), {
    name: "Error", message: "Source paths containing coverage glob metacharacters are unsupported",
  });
  for (const timeoutSeconds of [0, -1, 1.5]) {
    assert.throws(() => buildTestCommand(args, { timeoutSeconds }), { name: "Error", message: "Invalid gate timeout" });
  }
  const admin = buildTestCommand({ ...args, runner: "admin", tests: ["apps/admin/src/a.test.tsx"], changed: [] });
  assert.match(admin.configText!, /__no_changed_source_files__/);
});

for (const [label, result, message] of [
  ["spawn error", { status: null, signal: null, error: "EACCES" }, "EACCES"],
  ["signal", { status: null, signal: "SIGTERM" }, "SIGTERM"],
  ["missing status", { status: null, signal: null }, "no process status"],
] as const) test(`runner ${label} invalidates evidence without reading stale LCOV`, () => {
  const h = harness();
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
  h.ports.run = () => result;
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, 2);
  assert.equal(output.report.evidence, false);
  assert.deepEqual(output.report.toolErrors, [`node-aggregate: ${message}`]);
  assert.equal(output.report.rows[0]!.line, null);
});

for (const status of [0, 1]) test(`a runner exit ${status} without LCOV cannot become measured coverage`, () => {
  const h = harness({ red: status === 1 });
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
  const run = h.ports.run;
  h.ports.run = required => {
    const result = run(required);
    h.storage.delete(required.command.lcov);
    return result;
  };
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, status === 0 ? 2 : 1);
  assert.equal(output.report.rows[0]!.status, "NOT LOADED");
  assert.equal(output.report.rows[0]!.line, 0);
  assert.equal(output.report.evidence, false);
  assert.deepEqual(output.report.toolErrors, status === 0 ? [
    `node-aggregate: successful tests produced no fresh LCOV; ${h.commands[0]!.lcov}`,
  ] : []);
});

test("a TAP run containing only skipped tests is not execution evidence", () => {
  const h = harness();
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
  const run = h.ports.run;
  h.ports.run = required => {
    const result = run(required);
    h.storage.set(required.command.log, "# tests 1\n# pass 0\n# fail 0\n# skipped 1\n");
    return result;
  };
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, 2);
  assert.deepEqual(output.report.toolErrors, [`node-aggregate: no executed tests (only skipped/todo); ${h.commands[0]!.log}`]);
  assert.equal(output.report.rows[0]!.status, "NOT RUN");
});

for (const [label, json, status, expectedExit] of [
  ["success", { numTotalTests: 3, numPendingTests: 1, numTodoTests: 1, success: true }, 0, 0],
  ["pending only", { numTotalTests: 2, numPendingTests: 1, numTodoTests: 1, success: true }, 0, 2],
  ["missing totals", { success: true }, 0, 2],
  ["missing success", { numTotalTests: 1 }, 0, 2],
  ["concealed failure", { numTotalTests: 1, success: false }, 0, 1],
  ["nonzero exit", { numTotalTests: 1, success: false }, 1, 1],
] as const) test(`admin runner result: ${label}`, () => {
  const h = harness();
  h.storage.delete(path.join(repo, covering));
  const adminTest = "apps/admin/src/client.test.tsx";
  h.storage.set(path.join(repo, adminTest), "import 'vitest';");
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${adminTest}\n`);
  const run = h.ports.run;
  h.ports.run = required => {
    run(required);
    h.storage.set(required.command.resultFile!, JSON.stringify(json));
    return { status, signal: null };
  };
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, expectedExit);
  assert.equal(output.report.evidence, expectedExit === 0);
  assert.equal(output.report.runs[0]!.executedTests, label === "success" || label === "concealed failure" || label === "nonzero exit" || label === "missing success" ? 1 : 0);
  if (expectedExit === 2) assert.deepEqual(output.report.toolErrors, [
    `admin-aggregate: zero tests or incomplete Vitest result; ${h.commands[0]!.resultFile}`,
  ]);
  if (label === "concealed failure") assert.deepEqual(output.report.failures, [
    `admin-aggregate: Vitest reports failure despite gate exit 0; ${h.commands[0]!.resultFile}. Coverage not evidence.`,
  ]);
  if (label === "nonzero exit") assert.deepEqual(output.report.failures, [
    `admin-aggregate: test command exited 1; ${h.commands[0]!.log}. Coverage not evidence.`,
  ]);
});

test("malformed admin aliases stop selection before launch with a reviewable error", () => {
  const h = harness();
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
  h.storage.set("/repo/apps/admin/tsconfig.json", "{ invalid");
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, 2);
  assert.deepEqual(output.report.toolErrors, ["Cannot parse admin tsconfig aliases"]);
  assert.deepEqual(h.commands, []);
});

for (const config of [{}, { compilerOptions: {} }, { compilerOptions: { paths: {} } }]) {
  test(`admin alias configuration may omit paths: ${JSON.stringify(config)}`, () => {
    const h = harness();
    h.storage.set("/repo/apps/admin/tsconfig.json", JSON.stringify(config));
    h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
    const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
    assert.equal(output.exitCode, 0);
    assert.deepEqual(output.report.selectedTests, [covering]);
    assert.deepEqual(output.report.toolErrors, []);
  });
}

test("configured aliases discover a distant test and connect it to its measured source", () => {
  const h = harness();
  const aliasTest = "apps/admin/src/__tests__/aliased.test.tsx";
  h.storage.delete(path.join(repo, covering));
  h.storage.set("/repo/apps/admin/tsconfig.json", JSON.stringify({ compilerOptions: { baseUrl: "../..", paths: { "@rules": [source] } } }));
  h.storage.set(path.join(repo, aliasTest), "import '@rules'; import 'vitest';");
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n`);
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, 0);
  assert.deepEqual(output.report.selectedTests, [aliasTest]);
  assert.deepEqual(output.report.rows[0]!.loadedBy, [aliasTest]);
  assert.deepEqual(output.report.rows[0]!.selectedFor, [aliasTest]);
});

test("selection prints capped omissions and removes generated source from the denominator", () => {
  const h = harness();
  const generated = "apps/website/src/catalog.ts";
  const second = "apps/website/src/__tests__/second.test.ts";
  h.storage.set(path.join(repo, generated), "/** @generated by schema tooling */\nexport const value = 1;");
  h.storage.set(path.join(repo, second), "import '../rules.js'; import 'node:test';");
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\n${generated}\nTESTS TO RUN:\n`);
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports }, { cap: 1, totalCap: 1 });
  assert.equal(output.exitCode, 0);
  assert.deepEqual(output.report.files, [source]);
  assert.deepEqual(output.report.excluded, [{ file: generated, reason: "generated source header" }]);
  assert.deepEqual(output.report.omittedTests, [second]);
  assert.equal(output.report.rows.length, 1);
  assert.match(h.printed.join("\n"), /OMITTED BY CAP:\napps\/website\/src\/__tests__\/second\.test\.ts/);
});

test("missing versioned gate or rules fail closed without launching tests", () => {
  for (const missing of [gate, common]) {
    const h = harness();
    h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
    if (missing === gate) h.storage.delete(path.join(repo, gate));
    else h.storage.set(path.join(repo, common), "No owner rules heading");
    const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
    assert.equal(output.exitCode, 2);
    assert.deepEqual(h.commands, []);
    assert.deepEqual(output.report.toolErrors, [missing === gate ? `Missing test memory/load gate: ${gate}` : `Missing owner rules block in ${common}`]);
  }
});

test("a non-Error port failure is reported verbatim instead of escaping orchestration", () => {
  const h = harness();
  h.ports.isFile = () => { throw "inventory unavailable"; };
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, 2);
  assert.equal(output.report.evidence, false);
  assert.deepEqual(output.report.toolErrors, ["inventory unavailable"]);
  assert.deepEqual(h.commands, []);
  assert.match(h.storage.get("/out/report.md")!, /inventory unavailable/);
});

for (const [desktopTest, usesTsx] of [
  ["apps/desktop/src/main.test.ts", false],
  ["apps/desktop/src/renderer/views.test.ts", true],
] as const) test(`orchestration dispatches ${desktopTest} through the canonical desktop pass`, () => {
  const h = harness();
  h.storage.delete(path.join(repo, covering));
  h.storage.set(path.join(repo, desktopTest), "import 'node:test';");
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${desktopTest}\n`);
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, 0);
  assert.equal(h.commands.length, 1);
  assert.equal(h.commands[0]!.cwd, "/repo/apps/desktop");
  assert.equal(h.commands[0]!.args.includes("tsx"), usesTsx);
  assert.equal(h.commands[0]!.args.at(-1), path.relative("apps/desktop", desktopTest));
  assert.equal(output.report.runs[0]!.runner, usesTsx ? "desktop-tsx" : "desktop-node");
});

test("cancellation despite gate success is a test failure and cannot establish provenance", () => {
  const h = harness();
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
  const run = h.ports.run;
  h.ports.run = required => {
    const result = run(required);
    h.storage.set(required.command.log, "not ok 1 - cancelled request\n# tests 2\n# pass 1\n# fail 0\n# cancelled 1\n");
    return result;
  };
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, 1);
  assert.deepEqual(output.report.rows[0]!.loadedBy, []);
  assert.equal(output.report.evidence, false);
  assert.deepEqual(output.report.failures, [`node-aggregate: TAP reports failure/cancellation despite gate exit 0; ${h.commands[0]!.log}. Coverage not evidence.`]);
});

for (const removed of [source, covering]) test(`removing protected ${removed} during execution invalidates measurement`, () => {
  const h = harness();
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
  const run = h.ports.run;
  h.ports.run = required => {
    const result = run(required);
    h.storage.delete(path.join(repo, removed));
    return result;
  };
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, 2);
  assert.equal(output.report.evidence, false);
  assert.deepEqual(output.report.toolErrors, [`Source/test changed during measurement: ${removed}; rerun with a stable tree`]);
  assert.equal(output.report.rows[0]!.triage.label, "needs-run");
});

test("an admin timeout never treats a Node-shaped log as completed Vitest tests", () => {
  const h = harness();
  const adminTest = "apps/admin/src/client.test.tsx";
  h.storage.delete(path.join(repo, covering));
  h.storage.set(path.join(repo, adminTest), "import 'vitest';");
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${adminTest}\n`);
  const run = h.ports.run;
  h.ports.run = required => { run(required); return { status: 124, signal: null }; };
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, 2);
  assert.equal(output.report.runs[0]!.executedTests, 0);
  assert.equal(output.report.rows[0]!.status, "NOT RUN");
  assert.deepEqual(output.report.toolErrors, [`admin-aggregate: gate timeout after 600s; 0 completed test points before abort; TAP/coverage incomplete; ${h.commands[0]!.log}`]);
});

test("incompatible duplicate LCOV records invalidate the image and withhold provenance", () => {
  const h = harness();
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
  const run = h.ports.run;
  h.ports.run = required => {
    const result = run(required);
    const original = h.storage.get(required.command.lcov)!;
    h.storage.set(required.command.lcov, original + original.replace("DA:1,1", "DA:2,1"));
    return result;
  };
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, 2);
  assert.equal(output.report.rows[0]!.status, "MEASURED");
  assert.deepEqual(output.report.rows[0]!.loadedBy, []);
  assert.equal(output.report.evidence, false);
  assert.equal(output.report.rows[0]!.warnings.includes("incompatible lines layouts in duplicate SF records; coverage not evidence"), true);
});

test("unreadable unselected inventory is informational while unreadable changed source or reported tests fail closed", () => {
  const unrelated = "apps/website/src/elsewhere/unused.ts";
  for (const unavailable of [unrelated, source, covering]) {
    const h = harness();
    h.storage.set(path.join(repo, unrelated), "export const unused = 1;");
    h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
    const read = h.ports.readText;
    let reads = 0;
    h.ports.readText = required => {
      if (required.file === path.join(repo, unavailable) && ++reads >= (unavailable === source ? 2 : 1)) throw new Error(`EACCES ${unavailable}`);
      return read(required);
    };
    const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
    assert.equal(output.exitCode, unavailable === unrelated ? 0 : 2);
    assert.deepEqual(output.report.toolErrors, unavailable === unrelated ? [] : [`EACCES ${unavailable}`]);
    if (unavailable === unrelated) {
      assert.deepEqual(output.report.warnings, [`Informational: unselected inventory file unavailable during discovery: ${unrelated}`]);
      assert.deepEqual(output.report.rows[0]!.loadedBy, [covering]);
    } else assert.deepEqual(h.commands, []);
  }
});

test("a selected test disappearing after selection is rejected before launch", () => {
  const h = harness();
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
  const read = h.ports.readText;
  let reads = 0;
  h.ports.readText = required => {
    const text = read(required);
    if (required.file === path.join(repo, covering) && ++reads === 2) h.storage.delete(required.file);
    return text;
  };
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, 2);
  assert.deepEqual(output.report.toolErrors, [
    `Selected test file is missing: ${covering}`,
    `Source/test changed during measurement: ${covering}; rerun with a stable tree`,
  ]);
  assert.deepEqual(h.commands, []);
});

test("a selected test disappearing immediately before launch is rejected by the final file check", () => {
  const h = harness();
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n`);
  const print = h.ports.print;
  h.ports.print = required => {
    print(required);
    if (required.text.startsWith("Changed source files:")) h.storage.delete(path.join(repo, covering));
  };
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, 2);
  assert.deepEqual(output.report.toolErrors, [`Test disappeared before launch: ${covering}`]);
  assert.deepEqual(h.commands, []);
});

test("a reported browser test requires Playwright and never starts a Node runner", () => {
  const h = harness();
  const browserTest = "development/e2e/scoped.test.ts";
  h.storage.delete(path.join(repo, covering));
  h.storage.set(path.join(repo, browserTest), "import '@playwright/test';");
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${browserTest}\n`);
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, 2);
  assert.deepEqual(output.report.toolErrors, [`Browser test requires a separate scoped Playwright runner: ${browserTest}`]);
  assert.deepEqual(h.commands, []);
});

for (const bestRunner of ["node", "admin"] as const) test(`whole-image selection retains the better ${bestRunner} aggregate without unioning runners`, () => {
  const h = harness();
  const adminTest = "apps/admin/src/shared.test.tsx";
  h.storage.set(path.join(repo, adminTest), "import 'vitest';");
  h.storage.set("/repo/job.md", `CHANGED FILES:\n${source}\nTESTS TO RUN:\n${covering}\n${adminTest}\n`);
  const run = h.ports.run;
  h.ports.run = required => {
    const result = run(required);
    const runner = required.command.resultFile ? "admin" : "node";
    if (runner !== bestRunner) h.storage.set(required.command.lcov, h.storage.get(required.command.lcov)!.replace("LF:1", "DA:2,0\nLF:2"));
    return result;
  };
  const output = runCoverageChanged({ repo, input: "job.md", out: "/out", ports: h.ports });
  assert.equal(output.exitCode, 0);
  assert.equal(output.report.runs.length, 2);
  assert.equal(output.report.rows[0]!.runner, bestRunner);
  assert.equal(output.report.rows[0]!.line, 100);
  assert.deepEqual(output.report.rows[0]!.loadedBy, [adminTest, covering].sort());
  assert.deepEqual(output.report.rows[0]!.counters, { lf: 1, lh: 1, fnf: 1, fnh: 1, brf: 0, brh: 0 });
});
