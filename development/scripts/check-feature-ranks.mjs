// Node check for the feature rank table (`development/boundaries/feature-ranks.json`).
//
// The `feature-rank:<n>` rules in `.dependency-cruiser.mjs` judge import EDGES, so they cannot see a
// feature folder that has no edges: a new leaf feature, or imports into a folder the table does not
// name, would pass. This check compares the folder list with the table in both directions:
//   - a folder under features/ that holds production code and has no rank  -> error
//   - a rank for a folder that is gone or holds only tests                 -> error (the table cannot rot)
//   - a rank that is not a non-negative integer                            -> error
// A new feature that only imports `platform/` must still be added, at rank 0.
//
//   node development/scripts/check-feature-ranks.mjs <repoRoot> <feature-ranks.json> [--features <dir>] [--strict [--base <ref>]]
// Strict mode also checks the committed rank table (local default: HEAD).
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { debtAtBase } from "./lib/debt-base.mjs";

const TEST = /(^|\/)__tests__\/|\.test\.tsx?$/;
const SOURCE = /\.tsx?$/;
const SKIPPED_DIRECTORIES = new Set(["__tests__", "node_modules"]);

function isProductionSource(required, _optional = {}) {
  const { name, relativePath } = required;
  return SOURCE.test(name) && !name.endsWith(".d.ts") && !TEST.test(relativePath);
}

/** True when the folder holds at least one production source file, at any depth. */
function hasProductionCode(required, _optional = {}) {
  const { dir, relativeDir } = required;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
      if (hasProductionCode({ dir: path.join(dir, entry.name), relativeDir: relativePath })) return true;
    } else if (isProductionSource({ name: entry.name, relativePath })) return true;
  }
  return false;
}

function staleReason(required, _optional = {}) {
  return required.folders.includes(required.name) ? "folder holds no production code" : "folder does not exist";
}

function isRankTable(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRank(rank) {
  return Number.isInteger(rank) && rank >= 0;
}

function rankFreezeProblems({ ranks, baseRanks }) {
  if (!isRankTable(baseRanks)) return ["Base feature ranks must be a JSON object"];
  const existing = new Map(Object.entries(baseRanks));
  const invalidBase = [...existing].filter(([, rank]) => !isRank(rank));
  if (invalidBase.length) return invalidBase.map(([name]) => `Invalid base rank for ${name}`);

  const problems = [];
  // The folder check handles deletions. A surviving feature keeps its rank and a new one starts at zero.
  for (const [name, rank] of Object.entries(ranks)) {
    if (!isRank(rank)) continue;
    const previous = existing.get(name);
    if (rank === (previous ?? 0)) continue;
    problems.push(previous === undefined
      ? `new feature must start at rank 0: ${name} (found ${rank})`
      : `changed feature rank: ${name} (${previous} -> ${rank})`);
  }
  return problems;
}

/**
 * Compares the production feature folders with the rank table and, in strict mode, its base.
 * @param {{ featuresDir: string; ranks: Record<string, unknown>; tableName?: string }} required
 * @param {{ baseRanks?: unknown }} [optional]
 * @returns {{ production: number; problems: string[] }}
 */
export function checkFeatureRanks(required, { baseRanks } = {}) {
  const { featuresDir, ranks } = required;
  const folders = fs.readdirSync(featuresDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const production = folders.filter((name) => hasProductionCode({ dir: path.join(featuresDir, name), relativeDir: "" }));
  const problems = [];
  for (const name of production) {
    if (!Object.hasOwn(ranks, name)) problems.push(`unranked feature: ${name} (add it to ${required.tableName ?? "the rank table"})`);
  }
  for (const [name, rank] of Object.entries(ranks)) {
    if (!production.includes(name)) problems.push(`stale rank entry: ${name} (${staleReason({ folders, name })})`);
    if (!isRank(rank)) problems.push(`bad rank for ${name}: ${JSON.stringify(rank)} (a rank is a non-negative integer)`);
  }
  if (baseRanks !== undefined) problems.push(...rankFreezeProblems({ ranks, baseRanks }));
  return { production: production.length, problems };
}

function checkRankFile({ repoRoot, ranksFile, featuresRelative }, { baseRanks } = {}) {
  const ranks = JSON.parse(fs.readFileSync(ranksFile, "utf8"));
  if (!isRankTable(ranks)) {
    console.error(`Expected a rank table object in ${ranksFile}`);
    return 1;
  }
  const result = checkFeatureRanks({
    featuresDir: path.join(repoRoot, featuresRelative), ranks, tableName: ranksFile,
  }, { baseRanks });
  for (const problem of result.problems) console.error(problem);
  console.log(`${result.production} feature folders with production code; ${result.problems.length} problem(s)`);
  return result.problems.length ? 1 : 0;
}

function main({ argv, env }) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    features: { type: "string", default: "apps/website/src/features" },
    strict: { type: "boolean" },
    base: { type: "string" },
  } });
  const [repoRoot, ranksFile] = positionals;
  if (!repoRoot || !ranksFile || positionals.length !== 2) {
    console.error("usage: node check-feature-ranks.mjs <repoRoot> <feature-ranks.json> [--features <dir>] [--strict [--base <ref>]]");
    return 2;
  }
  const base = values.strict ? debtAtBase({ root: repoRoot, file: path.relative(repoRoot, ranksFile) }, {
    baseRef: values.base ?? env.TOVU_DEBT_BASE_REF,
    defaultRef: env.TOVU_DEBT_DEFAULT_REF,
  }) : undefined;
  if (base?.ok === false) {
    console.error(base.problem);
    return 1;
  }
  return checkRankFile({ repoRoot, ranksFile, featuresRelative: values.features }, { baseRanks: base?.data });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exit(main({ argv: process.argv.slice(2), env: process.env }));
}
