/** Owner spec: 2026-10-04 cov1; pure contract tests, no runners spawned. */
import assert from "node:assert/strict";
import test from "node:test";
import {
  changedSourceSet, parseJobReport, mergeLcov, evaluateFiles, classifyGap,
  renderFixPrompt, renderMarkdown, summarizeFiles, resultExitCode,
  readNodeSummary, type CoverageImage,
} from "../coverage-changed-model.js";

const file = "apps/website/src/sample.ts";
const source = "export function choose(value: boolean) {\n  if (value) return 1;\n  return 2;\n}\n";
function lcov(hit: number, alternate = false): string {
  return `SF:${file}\nFN:1,choose\nFNDA:${hit},choose\nFNF:1\nFNH:${hit ? 1 : 0}\nDA:1,1\nDA:2,${alternate ? 0 : hit}\nDA:3,${alternate ? hit : 0}\nLF:3\nLH:${hit ? 2 : 1}\nBRDA:2,0,0,${alternate ? 0 : hit}\nBRDA:2,0,1,${alternate ? hit : 0}\nBRF:2\nBRH:${hit ? 1 : 0}\nend_of_record\n`;
}

test("report blocks accept fences, links, anchors and bullets but stop at the next heading", () => {
  const result = parseJobReport({ text: `Cov1(Execution):\nTESTS TO RUN:\n\`\`\`\napps/admin/src/x.test.tsx\n\`\`\`\nCHANGED FILES:\n- [sample](${file}:12)\n- \`development/scripts/util.mjs\`\n- ${file}\nSTAGED:\napps/website/src/unrelated.ts\n` });
  assert.deepEqual(result.changed, [file, "development/scripts/util.mjs"]);
  assert.deepEqual(result.tests, ["apps/admin/src/x.test.tsx"]);
  assert.throws(() => parseJobReport({ text: "No CHANGED FILES block" }), /CHANGED FILES/);
  assert.deepEqual(parseJobReport({ text: "CHANGED FILES:\n(none)\nTESTS TO RUN:\n" }).changed, []);
  assert.deepEqual(parseJobReport({ text: `CHANGED FILES:\n[file.ts](${file}:12)\nTESTS TO RUN:\n[test.ts](development/scripts/__tests__/x.test.ts:8)\n` }).tests, ["development/scripts/__tests__/x.test.ts"]);
});

test("report parsing supports Markdown-only headings, fenced paths and an absent test block", () => {
  assert.deepEqual(parseJobReport({ text: `# Preamble\nignore.ts\n## **CHANGED FILES**\n~~~\n${file}\n~~~\n## TESTS TO RUN\napps/admin/src/a.test.tsx\napps/admin/src/not-a-test.ts\n## STOP\napps/admin/src/ignore.test.tsx` }, {}), {
    changed: [file], deleted: [], tests: ["apps/admin/src/a.test.tsx"],
  });
  assert.deepEqual(parseJobReport({ text: `CHANGED FILES: ${file}` }), { changed: [file], deleted: [], tests: [] });
  assert.throws(() => parseJobReport({ text: "TESTS TO RUN: x.test.ts" }), {
    name: "Error", message: "Job report is missing its CHANGED FILES: block",
  });
});

test("changed source filtering normalizes paths and preserves exact exclusion reasons", () => {
  const result = changedSourceSet({ paths: [
    "./apps/website/src/value.ts", "apps\\website\\src\\value.ts", "development/settings.json",
    "apps/admin/src/ambient.d.mts", "apps/admin/src/value.generated.ts", "apps/admin/src/value.gen.ts",
    "apps/admin/src/__mocks__/value.ts", "apps/admin/src/value.spec.ts", "other/value.ts",
  ] }, {});
  assert.deepEqual(result.files, ["apps/website/src/value.ts"]);
  assert.deepEqual(new Map(result.excluded.map(({ file, reason }) => [file, reason])), new Map([
    ["development/settings.json", "not JS/TS source"], ["apps/admin/src/ambient.d.mts", "type declaration"],
    ["apps/admin/src/value.generated.ts", "generated or build output"], ["apps/admin/src/value.gen.ts", "generated or build output"],
    ["apps/admin/src/__mocks__/value.ts", "test or fixture"], ["apps/admin/src/value.spec.ts", "test or fixture"],
    ["other/value.ts", "outside apps/ and development/"],
  ]));
  assert.throws(() => changedSourceSet({ paths: ["apps/../secret.ts"] }), {
    name: "Error", message: "Path escapes the source root: apps/../secret.ts",
  });
});

for (const [detail, message] of [
  ["DA:x,1", "Invalid LCOV DA position: x"],
  ["DA:1,-1", "Invalid LCOV DA count: -1"],
  ["BRDA:1,0,0", "Invalid BRDA: BRDA:1,0,0"],
  ["BRDA:1,0,0,no", "Invalid LCOV BRDA count: no"],
  ["FN:no,choose", "Invalid FN: FN:no,choose"],
  ["FNDA:-1,choose", "Invalid FNDA: FNDA:-1,choose"],
  ["FN:1,choose", "LCOV function choose is missing FNDA"],
  ["FN:1,choose\nFN:2,choose\nFNDA:1,choose", "LCOV function choose is missing FNDA"],
  ["FNDA:1,orphan", `LCOV FNDA has no matching FN: ${file}`],
  ["LF:bad", "Invalid LCOV LF: bad"],
  ["LF:1", `LCOV LF does not match detail records in ${file}`],
] as const) test(`LCOV rejects malformed or inconsistent detail: ${detail}`, () => {
  assert.throws(() => mergeLcov({ text: `SF:${file}\n${detail}\nend_of_record\n`, normalizePath: p => p }), {
    name: "Error", message,
  });
});

test("LCOV preserves duplicate anonymous declarations and maximum per-identity hits", () => {
  const text = `TN:scope\r\nSF:relative.ts\r\nFN:1,9,(anonymous)\r\nFN:1,(anonymous)\r\nFNDA:3,(anonymous)\r\nFNDA:0,(anonymous)\r\nDA:1,3\r\nDA:1,1\r\nBRDA:1,0,0,4\r\nBRDA:1,0,0,1\r\nend_of_record\r\n`;
  const images = mergeLcov({ text, normalizePath: p => `apps/website/src/${p}` }, {});
  assert.deepEqual([...images.keys()], ["apps/website/src/relative.ts"]);
  const image = images.get("apps/website/src/relative.ts")!;
  assert.deepEqual([...image.lines], [[1, 3]]);
  assert.deepEqual([...image.branches], [["1,0,0", 4]]);
  assert.deepEqual([...image.functions.values()], [
    { name: "(anonymous)", line: 1, key: "1:(anonymous):0", hits: 3 },
    { name: "(anonymous)", line: 1, key: "1:(anonymous):1", hits: 0 },
  ]);
});

test("duplicate SF layouts warn separately for missing line, branch and function identities", () => {
  const first = `SF:${file}\nFN:1,first\nFNDA:1,first\nDA:1,1\nBRDA:1,0,0,1\nend_of_record\n`;
  const second = `SF:${file}\nFN:2,second\nFNDA:1,second\nDA:2,1\nBRDA:2,0,0,1\nend_of_record\n`;
  const rows = evaluateFiles({ files: [file], coverage: mergeLcov({ text: first + second, normalizePath: p => p }) });
  const expectedWarnings = [
    "incompatible lines layouts in duplicate SF records; coverage not evidence",
    "incompatible branch layouts in duplicate SF records; coverage not evidence",
    "incompatible functions layouts in duplicate SF records; coverage not evidence",
  ];
  assert.deepEqual(rows[0]!.warnings, expectedWarnings);
  assert.deepEqual(rows[0]!.counters, { lf: 2, lh: 2, brf: 2, brh: 2, fnf: 2, fnh: 2 });
  assert.equal(rows[0]!.evidence, false);
  const omitted = mergeLcov({ text: first + `SF:${file}\nend_of_record\n`, normalizePath: p => p });
  assert.deepEqual(omitted.get(file)!.warnings, expectedWarnings);
});

test("compatible duplicate function images preserve a larger hit count and union a missed function", () => {
  const block = ({ first, second }: { first: number; second: number }, _optional = {}) => `SF:${file}\nFN:1,first\nFN:2,second\nFNDA:${first},first\nFNDA:${second},second\nend_of_record\n`;
  const images = mergeLcov({ text: block({ first: 5, second: 0 }) + block({ first: 1, second: 2 }), normalizePath: p => p });
  assert.deepEqual([...images.get(file)!.functions.values()], [
    { name: "first", line: 1, key: "1:first:0", hits: 5 },
    { name: "second", line: 2, key: "2:second:0", hits: 2 },
  ]);
  assert.deepEqual(images.get(file)!.warnings, []);
});

test("file rows preserve explicit provenance, triage and external integrity warnings", () => {
  const image: CoverageImage = { file, lines: new Map(), branches: new Map(), functions: new Map([
    ["1:f:0", { key: "1:f:0", name: "f", line: 1, hits: 1 }],
  ]), warnings: ["image warning"] };
  const row = evaluateFiles({ files: [file], coverage: new Map([[file, image]]),
    loadedBy: new Map([[file, ["z.test.ts", "a.test.ts"]]]), selectedFor: new Map([[file, ["z.test.ts", "a.test.ts"]]]),
    runners: new Map([[file, "node"]]), invalid: new Map([[file, ["source changed"]]]),
  })[0]!;
  assert.deepEqual([row.line, row.branch, row.funcs], [100, 100, 100]);
  assert.deepEqual(row.warnings, ["image warning", "source changed"]);
  assert.deepEqual(row.loadedBy, ["a.test.ts", "z.test.ts"]);
  assert.deepEqual(row.selectedFor, ["a.test.ts", "z.test.ts"]);
  assert.equal(row.runner, "node");
  assert.equal(row.evidence, false);
  assert.deepEqual(row.uncoveredLines, ["whole file (no LCOV record)"]);
  const triage = { label: "refactor-candidate" as const, reasons: ["direct Electron boundary"] };
  image.warnings = [];
  assert.deepEqual(evaluateFiles({ files: [file], coverage: new Map([[file, image]]), triage: new Map([[file, triage]]) })[0]!.triage, triage);
});

test("file rows sort by each metric in turn before using the lexical path tie-break", () => {
  const image = ({ name, lineHits, branchHits, functionHits }: { name: string; lineHits: number; branchHits: number; functionHits: number }, _optional = {}): CoverageImage => ({
    file: name, lines: new Map([[1, 1], [2, lineHits]]), branches: new Map([["1,0,0", 1], ["1,0,1", branchHits]]),
    functions: new Map([["f", { key: "f", name: "f", line: 1, hits: 1 }], ["g", { key: "g", name: "g", line: 2, hits: functionHits }]]), warnings: [],
  });
  const images = [image({ name: "z.ts", lineHits: 1, branchHits: 1, functionHits: 1 }),
    image({ name: "a.ts", lineHits: 1, branchHits: 1, functionHits: 1 }),
    image({ name: "f.ts", lineHits: 1, branchHits: 1, functionHits: 0 }),
    image({ name: "b.ts", lineHits: 1, branchHits: 0, functionHits: 1 }),
    image({ name: "l.ts", lineHits: 0, branchHits: 1, functionHits: 1 })];
  const rows = evaluateFiles({ files: images.map(i => i.file), coverage: new Map(images.map(i => [i.file, i])) });
  assert.deepEqual(rows.map(row => row.file), ["l.ts", "b.ts", "f.ts", "a.ts", "z.ts"]);
  assert.deepEqual(rows.map(row => [row.line, row.branch, row.funcs]), [[50, 100, 100], [100, 50, 100], [100, 100, 50], [100, 100, 100], [100, 100, 100]]);
  assert.deepEqual(rows.map(row => resultExitCode({ rows: [row] })), [1, 1, 1, 0, 0]);
  const prompt = renderFixPrompt({ rows, rules: "", input: "HEAD", out: "/out" });
  assert.match(prompt, /b\.ts \| MEASURED \| line 100\.00%, branch 50\.00%, functions 100\.00%/);
  assert.match(prompt, /f\.ts \| MEASURED \| line 100\.00%, branch 100\.00%, functions 50\.00%/);
  assert.deepEqual(evaluateFiles({ files: ["a.ts", "a.ts"], coverage: new Map([["a.ts", images[1]!]]) }).map(row => row.file), ["a.ts", "a.ts"]);
});

test("summary combines measured files per runner and leaves unrun means unknown", () => {
  const coverage = mergeLcov({ text: lcov(1) + lcov(1).replaceAll(file, "apps/website/src/second.ts"), normalizePath: p => p });
  const rows = evaluateFiles({ files: [file, "apps/website/src/second.ts"], coverage, runners: new Map([[file, "node"], ["apps/website/src/second.ts", "node"]]) });
  assert.deepEqual(summarizeFiles({ rows }, {}), {
    fileCount: 2, notRun: 0, notLoaded: 0, mean: { line: 200 / 3, branch: 50, funcs: 100 },
    byRunner: { node: { lf: 6, lh: 4, brf: 4, brh: 2, fnf: 2, fnh: 2, fileCount: 2 } },
  });
  assert.deepEqual(summarizeFiles({ rows: [] }), { fileCount: 0, notRun: 0, notLoaded: 0, mean: { line: null, branch: null, funcs: null }, byRunner: {} });
  const unrun = evaluateFiles({ files: [file], coverage }, { ranFiles: new Set() });
  assert.equal(resultExitCode({ rows: unrun }, {}), 1);
  assert.deepEqual(summarizeFiles({ rows: unrun }).mean, { line: null, branch: null, funcs: null });
});

test("the exit gate refuses each independently unknown metric in a caller-supplied row", () => {
  const row = evaluateFiles({ files: [file], coverage: mergeLcov({ text: lcov(1) + lcov(1, true), normalizePath: p => p }) })[0]!;
  assert.equal(resultExitCode({ rows: [row] }), 0);
  for (const unknown of [{ line: null }, { branch: null }, { funcs: null }]) {
    assert.equal(resultExitCode({ rows: [{ ...row, ...unknown }] }), 1);
  }
});

test("Markdown with executed tests reports measured gaps, selection reasons and nullable function positions", () => {
  const coverage = mergeLcov({ text: `SF:${file}\nFN:1,missed\nFN:undefined,unknown\nFNDA:0,missed\nFNDA:0,unknown\nDA:1,1\nDA:2,0\nBRDA:2,0,0,0\nend_of_record\n`, normalizePath: p => p });
  const rows = evaluateFiles({ files: [file], coverage, loadedBy: new Map([[file, ["one.test.ts"]]]) });
  const markdown = renderMarkdown({ rows, input: "job.md", selectedTests: ["one.test.ts", "two.test.ts"], omittedTests: ["cap.test.ts"], failures: [], toolErrors: [],
    runs: [{ id: "aggregate", tests: ["one.test.ts"], status: 0, log: "out.log", command: "node one.test.ts", role: "aggregate", executedTests: 1 }],
    picks: [{ test: "one.test.ts", reason: "imports source", changedFile: file }, { test: "two.test.ts", reason: "explicit report" }],
    warnings: ["scope warning"], excluded: [{ file: "fixture.json", reason: "not source" }],
  }, {});
  assert.match(markdown, /Coverage evidence: valid for this exact selected scope\./);
  assert.match(markdown, /\| 50\.00 \(50\.00\) \| 0\.00 \(100\.00\) \| 0\.00 \(100\.00\) \|/);
  assert.match(markdown, /functions: missed \(index 1\), unknown; branches: 1 uncovered \(IDs 2,0,0\)/);
  assert.match(markdown, /one\.test\.ts — imports source for apps\/website\/src\/sample\.ts/);
  assert.match(markdown, /two\.test\.ts — explicit report/);
  assert.match(markdown, /- cap\.test\.ts/);
  assert.match(markdown, /- scope warning/);
  assert.match(markdown, /- fixture\.json: not source/);
});

test("Markdown distinguishes zero-test causes and hides stale measured rows while retaining deleted and missing rows", () => {
  const rows = evaluateFiles({ files: [file, "gone.ts", "missing.ts"], coverage: mergeLcov({ text: lcov(1), normalizePath: p => p }) }, { deleted: new Set(["gone.ts"]), missing: new Set(["missing.ts"]) });
  const base = { rows, input: "HEAD", selectedTests: ["selected.test.ts"], omittedTests: [], failures: [], toolErrors: [] };
  const zero = { id: "zero", tests: ["selected.test.ts"], status: 0, log: "zero.log", command: "node", role: "aggregate", executedTests: 0 };
  const selected = renderMarkdown({ ...base, runs: [zero] });
  assert.match(selected, /^# Coverage of changed files — no tests ran: selected runners reported no executed tests/);
  assert.match(selected, /DELETED|deleted — not measured/);
  assert.match(selected, /WARNING: missing — not measured/);
  assert.match(selected, /NOT RUN \/ unmeasured \/ NOT EVIDENCE/);
  assert.doesNotMatch(selected, /66\.67|50\.00|MEASURED \/|missed \(index/);
  assert.match(renderMarkdown({ ...base, selectedTests: [], runs: [] }), /^# Coverage of changed files — no tests ran: no eligible tests selected/);
  assert.match(renderMarkdown({ ...base, toolErrors: ["tool failed"], runs: [zero] }), /^# Coverage of changed files — no tests ran: tool failed/);
  assert.match(renderMarkdown({ ...base, failures: ["red"], runs: [{ ...zero, executedTests: 1 }] }), /NOT EVIDENCE \(test\/tool\/integrity failures or unrun scope\)/);
});

test("Markdown renders unloaded and unrun rows honestly when another runner executed tests", () => {
  const rows = evaluateFiles({ files: ["unloaded.ts", "unrun.ts"], coverage: new Map() }, { ranFiles: new Set(["unloaded.ts"]) });
  const markdown = renderMarkdown({ rows, input: "HEAD", selectedTests: ["unrelated.test.ts"], omittedTests: [], failures: [], toolErrors: [],
    runs: [{ id: "legacy", tests: ["unrelated.test.ts"], status: 0, log: "out.log", command: "node", role: "aggregate" }],
  });
  assert.match(markdown, /^# Coverage of changed files\n/);
  assert.match(markdown, /\| unloaded\.ts \| NOT LOADED \/ unmeasured \| 0\.00 \(100\.00\)/);
  assert.match(markdown, /functions: unknown until loaded; branches: unknown uncovered/);
  assert.match(markdown, /\| unrun\.ts \| NOT RUN \/ unmeasured \/ NOT EVIDENCE \| N\/A \| N\/A \| N\/A \|/);
  assert.match(markdown, /executed tests unknown: node/);
  assert.match(markdown, /NOT EVIDENCE \(test\/tool\/integrity failures or unrun scope\)/);
});

test("Markdown escapes human triage text and supports known metrics with unknown distances", () => {
  const rows = evaluateFiles({ files: [file], coverage: mergeLcov({ text: lcov(1), normalizePath: p => p }),
    triage: new Map([[file, { label: "needs-test", reasons: ["first|second\nnext"] }]]),
  }).map(row => ({ ...row, distance: { line: null, branch: null, funcs: null } }));
  const markdown = renderMarkdown({ rows, input: "HEAD", selectedTests: [], omittedTests: [], failures: [], toolErrors: [],
    runs: [{ id: "one", tests: [], status: 0, log: "one.log", command: "node", role: "aggregate", executedTests: 1 }],
  });
  assert.match(markdown, /66\.67 \(N\/A\) \| 50\.00 \(N\/A\) \| 100\.00 \(N\/A\)/);
  assert.equal(markdown.includes("needs-test: first\\|second next"), true);
});

test("fix prompt renders trustworthy gaps and separates unmeasured rows without treating them as fixes", () => {
  const rows = evaluateFiles({ files: [file, "unloaded.ts", "gone.ts"], coverage: mergeLcov({ text: lcov(1), normalizePath: p => p }) }, { deleted: new Set(["gone.ts"]) });
  const prompt = renderFixPrompt({ rows, rules: " owner rules ", input: "HEAD", out: "/out" }, {});
  assert.match(prompt, /Fix the measured gaps below with behavior assertions/);
  assert.match(prompt, /sample\.ts \| MEASURED \| line 66\.67%, branch 50\.00%, functions 100\.00%/);
  assert.match(prompt, /Tests with instrumented hits: none/);
  assert.match(prompt, /Remeasure before diagnosing gaps:\n- unloaded\.ts \| NOT LOADED/);
  assert.match(prompt, /Deleted — not measured:\n- gone\.ts/);
  assert.equal(prompt.endsWith("owner rules\n"), true);
  const green = evaluateFiles({ files: [file], coverage: mergeLcov({ text: lcov(1) + lcov(1, true), normalizePath: p => p }) });
  assert.match(renderFixPrompt({ rows: green, rules: "", input: "HEAD", out: "/out" }), /No measured coverage gaps require code changes/);
  assert.equal(resultExitCode({ rows: green }), 0);
});

test("Node summaries distinguish absent counters, final counters and completed non-skipped points", () => {
  assert.deepEqual(readNodeSummary({ text: "ok 1 - done\nnot ok 2 - broke\nok 3 - skipped # SKIP\nok 4 - future # TODO\n" }, {}), {
    complete: false, tests: 0, pass: 0, fail: 0, cancelled: 0, executedTests: 2, failedTests: ["broke"], durationMs: undefined,
  });
  assert.deepEqual(readNodeSummary({ text: "# tests 99\n# pass 98\n# fail 1\n\u001b[32m# tests 3\u001b[0m\n# pass 1\n# fail 1\n# cancelled 1\n# duration_ms 12.5\n" }), {
    complete: true, tests: 3, pass: 1, fail: 1, cancelled: 1, executedTests: 2, failedTests: [], durationMs: 12.5,
  });
});

test("git denominator includes untracked source and excludes fixtures/generated/tests/declarations", () => {
  const result = changedSourceSet({ paths: [file, "development/scripts/new.ts", "apps/admin/src/x.test.tsx", "apps/website/src/__tests__/fixture.ts", "apps/website/src/fixtures/x.ts", "apps/desktop/dist/main.js", "apps/website/src/generated/x.ts", "development/e2e/page.spec.ts", "apps/admin/src/x.d.ts", "README.md", file] });
  assert.deepEqual(result.files, [file, "development/scripts/new.ts"]);
  assert.equal(result.excluded.length, 8);
  assert.throws(() => changedSourceSet({ paths: ["apps/../../outside.ts"] }), /outside|escape/);
});

test("cov2 report preserves deletion markers after bullets, code paths and file links", () => {
  const deleted = "apps/website/src/features/media/created-by.ts";
  const result = parseJobReport({ text: `CHANGED FILES:\n- ${deleted} (deleted)\n- [sample](${file}:12) (deleted)\n- development/scripts/kept.ts\nTESTS TO RUN:\n` });
  assert.deepEqual(result.deleted, [deleted, file]);
  assert.deepEqual(result.changed, [deleted, file, "development/scripts/kept.ts"]);
});

test("cov2 zero runs and skipped source rows have unknown metrics and no gap/refactor claims", () => {
  const deleted = "apps/website/src/deleted.ts", missing = "apps/website/src/missing.ts";
  const rows = evaluateFiles({ files: [file, deleted, missing], coverage: new Map(), sources: new Map([[file, source]]), triage: new Map([[file, classifyGap({ complexity: 99 })]]) }, { ranFiles: new Set(), deleted: new Set([deleted]), missing: new Set([missing]) });
  assert.deepEqual(rows.map((row) => row.status).sort(), ["DELETED", "MISSING", "NOT RUN"]);
  for (const row of rows) {
    assert.equal(row.line, null);
    assert.equal(row.distance.line, null);
    assert.deepEqual(row.uncoveredFunctions, []);
    assert.deepEqual(row.uncoveredLines, []);
    assert.notEqual(row.triage.label, "refactor-candidate");
    assert.equal(row.evidence, false);
  }
  const markdown = renderMarkdown({ rows, input: "job.md", selectedTests: [], omittedTests: [], failures: [], toolErrors: [], runs: [], noTestsReason: "no eligible tests selected" });
  assert.match(markdown.split("\n")[0]!, /no tests ran: no eligible tests selected/);
  assert.match(markdown, /deleted — not measured/);
  assert.match(markdown, /WARNING.*missing/);
  assert.doesNotMatch(markdown, /0\.00|refactor-candidate|valid for this exact/);
  assert.equal(summarizeFiles({ rows }).fileCount, 1);
  assert.equal(summarizeFiles({ rows }).mean.line, null);
  assert.equal(resultExitCode({ rows: rows.filter((row) => row.status !== "NOT RUN") }), 0);
  const prompt = renderFixPrompt({ rows, rules: "owner rules", input: "job.md", out: "/out" });
  assert.match(prompt, /remeasure/i);
  assert.doesNotMatch(prompt, /refactor-candidate|line 0\.00/);
});

test("cov2 unloaded rows cannot inherit a refactor diagnosis from static complexity", () => {
  const row = evaluateFiles({ files: [file], coverage: new Map(), triage: new Map([[file, classifyGap({ complexity: 99 })]]) })[0]!;
  assert.equal(row.status, "NOT LOADED");
  assert.equal(row.triage.label, "needs-test");
});

test("duplicate SF records union hit identities instead of summing their denominators", () => {
  const coverage = mergeLcov({ text: lcov(1) + lcov(1, true), normalizePath: (p) => p });
  const rows = evaluateFiles({ files: [file], coverage, sources: new Map([[file, source]]) });
  assert.equal(rows[0]!.line, 100);
  assert.equal(rows[0]!.branch, 100);
  assert.equal(rows[0]!.funcs, 100);
  assert.equal(rows[0]!.counters!.lf, 3);
  assert.deepEqual(rows[0]!.uncoveredLines, []);
});

test("no LCOV record stays 0% NOT LOADED; loaded no-branch/no-function files are 100% on empty axes", () => {
  const rows = evaluateFiles({ files: [file, "development/scripts/missing.ts"], coverage: mergeLcov({ text: lcov(1), normalizePath: (p) => p }), sources: new Map([[file, source], ["development/scripts/missing.ts", "export const x = 1;"]]) });
  assert.equal(rows[0]!.file, "development/scripts/missing.ts");
  assert.equal(rows[0]!.status, "NOT LOADED");
  assert.deepEqual([rows[0]!.line, rows[0]!.branch, rows[0]!.funcs], [0, 0, 0]);
  assert.equal(rows[0]!.counters, null);
  const summary = summarizeFiles({ rows });
  assert.equal(summary.fileCount, 2);
  assert.equal(summary.notLoaded, 1);
  assert.equal(summary.mean.line, 100 / 3);
  const leaf = mergeLcov({ text: `SF:${file}\nDA:1,1\nLF:1\nLH:1\nend_of_record\n`, normalizePath: (p) => p });
  assert.equal(resultExitCode({ rows: evaluateFiles({ files: [file], coverage: leaf }) }), 0);
  const noRecord = evaluateFiles({ files: [file], coverage: new Map(), unloadedFunctions: new Map([[file, ["declared", "arrow"]]]) })[0]!;
  assert.deepEqual(noRecord.uncoveredFunctions.map((fn) => fn.name), ["declared", "arrow"]);
});

test("uncovered ranges and repeated anonymous functions keep distinct identities", () => {
  const text = `SF:${file}\nFN:1,(anonymous)\nFN:3,(anonymous)\nFNDA:1,(anonymous)\nFNDA:0,(anonymous)\nFNF:2\nFNH:1\nDA:1,1\nDA:2,0\nDA:3,0\nDA:5,0\nLF:4\nLH:1\nend_of_record\n`;
  const row = evaluateFiles({ files: [file], coverage: mergeLcov({ text, normalizePath: (p) => p }) })[0]!;
  assert.deepEqual(row.uncoveredLines, ["2-3", "5"]);
  assert.deepEqual(row.uncoveredFunctions.map((f) => f.name), ["(anonymous)"]);
  assert.equal(row.funcs, 50);
  assert.equal(evaluateFiles({ files: [file], coverage: mergeLcov({ text: text.replace("FN:3", "FN:undefined"), normalizePath: (p) => p }) })[0]!.uncoveredFunctions[0]!.line, null);
});

test("Vitest zero-hit include records and mocked call sites do not claim actual loading", () => {
  const text = `SF:${file}\nFN:1,choose\nFNDA:0,choose\nFNF:1\nFNH:0\nDA:1,0\nLF:1\nLH:0\nBRDA:1,0,0,-\nBRF:1\nBRH:0\nend_of_record\n`;
  const row = evaluateFiles({ files: [file], coverage: mergeLcov({ text, normalizePath: (p) => p }), selectedFor: new Map([[file, ["mocking.test.ts"]]]) })[0]!;
  assert.equal(row.status, "NOT LOADED");
  assert.deepEqual(row.loadedBy, []);
  assert.equal(row.branch, 0);
  assert.equal(row.uncoveredFunctions[0]!.name, "choose");
});

test("incompatible branch images and truncated LCOV cannot manufacture green", () => {
  const coverage = mergeLcov({ text: lcov(1) + lcov(1, true).replaceAll("BRDA:2,0", "BRDA:9,7"), normalizePath: (p) => p });
  const rows = evaluateFiles({ files: [file], coverage });
  assert.equal(rows[0]!.evidence, false);
  assert.match(rows[0]!.warnings.join(" "), /incompatible.*branch/i);
  assert.equal(resultExitCode({ rows }), 2);
  assert.throws(() => mergeLcov({ text: lcov(1).replace("end_of_record", ""), normalizePath: (p) => p }), /truncated/);
  assert.throws(() => mergeLcov({ text: lcov(1).replace("LF:3", "LF:9"), normalizePath: (p) => p }), /LF/);
});

test("triage uses explicit evidence and never labels branch positions phantom", () => {
  assert.equal(classifyGap({ complexity: 10 }).label, "refactor-candidate");
  assert.equal(classifyGap({ runtimeReasons: ["direct Electron import"] }).label, "refactor-candidate");
  assert.equal(classifyGap({ mockCounts: [5, 6] }).label, "refactor-candidate");
  assert.equal(classifyGap({ mockCounts: [5, 0], complexity: 3 }).label, "needs-test");
  assert.equal(classifyGap({}).label, "needs-test");
});

test("prompt lists every gap, keeps code-only rules and treats failed runs as not evidence", () => {
  const rows = evaluateFiles({ files: [file, "development/scripts/missing.ts"], coverage: mergeLcov({ text: lcov(1), normalizePath: (p) => p }) });
  const prompt = renderFixPrompt({ rows, rules: "## Hard rules (owner)\n- Do NOT run tests.\n", input: "HEAD", out: "/tmp/cov1", failures: ["test failed"] });
  assert.match(prompt, /<<SUBAGENT_DISPATCH>>/);
  assert.match(prompt, /NOT LOADED/);
  assert.match(prompt, /needs-test/);
  assert.match(prompt, /not evidence/i);
  assert.match(prompt, /Do NOT run tests/);
  assert.match(prompt, /instrumented.*source/i);
  assert.match(prompt, /apps\/website\/src\/sample.ts/);
  assert.equal(resultExitCode({ rows, testFailures: ["red"] }), 1);
  assert.equal(resultExitCode({ rows, toolErrors: ["missing path"] }), 2);
  const markdown = renderMarkdown({ rows, input: "HEAD", selectedTests: [], omittedTests: [], failures: [], toolErrors: [], runs: [] });
  assert.match(markdown, /NOT RUN/);
  assert.doesNotMatch(markdown, /0\.00 \(100\.00\)/);
  assert.match(markdown, /Overall/);
});
