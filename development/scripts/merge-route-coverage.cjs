const { copyFileSync, linkSync, readFileSync, writeFileSync, statSync, mkdtempSync, readdirSync, rmSync, createWriteStream } = require("node:fs");
const { dirname, join } = require("node:path");
const { pipeline } = require("node:stream/promises");
const { Readable } = require("node:stream");
const { lcov } = require("node:test/reporters");

// Use the same Node 24 merge and reporter as --experimental-test-coverage. LCOV's branch
// ordinals are local to one report, so combining BRDA records across jobs changes the metric.
const { TestCoverage } = require("internal/test_runner/coverage");
const COVERAGE_FILE = /^coverage-\d+-\d{13}-\d+\.json$/;

/** Stage read-only inputs without doubling disk use when artifacts share the output filesystem. */
function stageCoverageFile({ source, destination }, _options = {}) {
  try {
    linkSync(source, destination);
  } catch (error) {
    if (error.code !== "EXDEV") throw error;
    copyFileSync(source, destination);
  }
}

function stageShard({ shard, staging, nextId }, _options = {}) {
  const files = readdirSync(shard).filter(file => COVERAGE_FILE.test(file));
  if (!files.length) throw new Error(`No raw coverage files in ${shard}`);
  for (const file of files) {
    // Runners can reuse PIDs and timestamps. Keep every input while satisfying Node's filename pattern.
    stageCoverageFile({ source: join(shard, file), destination: join(staging, `coverage-${nextId++}-1000000000000-0.json`) });
  }
  return nextId;
}

async function mergeRouteCoverage({ output, shards }, { cwd = process.cwd() } = {}) {
  if (!shards.length) throw new Error("Expected at least one route coverage shard");
  const staging = mkdtempSync(join(dirname(output), "node-merge-"));
  try {
    let nextId = 1;
    for (const shard of shards) nextId = stageShard({ shard, staging, nextId });
    const coverage = new TestCoverage(staging, undefined, {
      cwd,
      coverageExcludeGlobs: ["**/__no_route_coverage_gate_exclusions__/**"],
      sourceMaps: false,
    });
    const summary = coverage.summary();
    if (!summary.files.length) throw new Error("Merged route coverage contains no source files");
    await pipeline(Readable.from([{ type: "test:coverage", data: { summary } }]), lcov(), createWriteStream(output));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

const manifest = "completion.json";

function inventory(shard) {
  return readdirSync(shard).filter(file => COVERAGE_FILE.test(file)).sort()
    .map(file => [file, statSync(join(shard, file)).size]);
}

// Only a finished test command may seal its output. V8 can leave valid files even after a crash.
function completeShard(shard) {
  const files = inventory(shard);
  if (!files.length) throw new Error("No raw coverage files in " + shard);
  for (const [file] of files) {
    const raw = JSON.parse(readFileSync(join(shard, file), "utf8"));
    if (!Array.isArray(raw.result) || !raw.result.length) throw new Error("Incomplete coverage in " + file);
  }
  writeFileSync(join(shard, manifest), JSON.stringify(files));
}

function checkShard(shard) {
  let expected;
  try {
    expected = readFileSync(join(shard, manifest), "utf8");
  } catch (cause) {
    throw new Error("Missing completion manifest in " + shard, { cause });
  }
  const files = inventory(shard);
  if (!files.length || JSON.stringify(files) !== expected) throw new Error("Incomplete coverage in " + shard);
}

async function run(args) {
  if (args[0] === "--complete") return completeShard(args[1]);
  const integrity = args[0] === "--integrity";
  const [output, ...shards] = integrity ? args.slice(1) : args;
  if (integrity) shards.forEach(checkShard);
  await mergeRouteCoverage({ output, shards });
}

module.exports = { mergeRouteCoverage };
if (require.main === module) {
  run(process.argv.slice(2)).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
