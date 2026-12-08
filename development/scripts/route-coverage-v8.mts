import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rawFiles = (dir: string) => readdirSync(dir).filter(name => /^coverage-\d+-\d{13}-\d+\.json$/.test(name));

if (process.argv[2] === "compact") {
  const { isMeasurableRouteFile, REPO_ROOT } = await import("./route-coverage-lib.js");
  const [input, output] = process.argv.slice(3);
  if (!input || !output) throw new Error("Expected raw and compact V8 coverage directories");
  mkdirSync(output, { recursive: true });
  for (const name of rawFiles(input)) {
    const raw = JSON.parse(readFileSync(path.join(input, name), "utf8"));
    const result = raw.result.filter(({ url }: { url: string }) => url.startsWith("file:") && isMeasurableRouteFile(path.relative(REPO_ROOT, fileURLToPath(url))));
    if (result.length === 0) continue;
    const maps = raw["source-map-cache"];
    const usedMaps = Object.fromEntries(result.flatMap(({ url }: { url: string }) => maps?.[url] ? [[url, maps[url]]] : []));
    writeFileSync(path.join(output, name), JSON.stringify({ result, "source-map-cache": usedMaps }));
  }
  if (rawFiles(output).length === 0) throw new Error(`No route coverage in ${input}`);
} else {
  // This is the only child of a fresh Node test runner. Stage the saved profiles in the runner's
  // own coverage directory before it collects. Node unions V8 ranges before it assigns LCOV IDs.
  const output = process.env.NODE_V8_COVERAGE;
  const inputs = process.env.TOVU_ROUTE_V8_INPUTS;
  if (!output || !inputs) throw new Error("Expected Node's coverage directory and route V8 shard directories");
  let index = 0;
  for (const dir of inputs.split(path.delimiter)) {
    const files = rawFiles(dir);
    if (!files.length) throw new Error(`No V8 coverage in ${dir}`);
    for (const file of files) copyFileSync(path.join(dir, file), path.join(output, `coverage-${++index}-1000000000000-0.json`));
  }
}
