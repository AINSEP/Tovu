const { copyFileSync, linkSync, mkdtempSync, readdirSync, rmSync, createWriteStream } = require("node:fs");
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

module.exports = { mergeRouteCoverage };
if (require.main === module) {
  const [, , output, ...shards] = process.argv;
  mergeRouteCoverage({ output, shards }).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
