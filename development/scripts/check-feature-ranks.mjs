// Node check for the feature rank table (`development/boundaries/feature-ranks.json`).
//
// The `feature-rank:<n>` rules in `.dependency-cruiser.mjs` judge import EDGES, so they cannot see a
// feature folder that has no edges: a new leaf feature, or imports into a folder the table does not
// name, would pass. This check compares the folder list with the table in both directions:
//   - a folder under features/ that holds production code and has no rank  -> error
//   - a rank for a folder that is gone or holds only tests                 -> error (the table cannot rot)
//   - a rank that is not a non-negative integer                            -> error
// The base commit freezes retained ranks. A new feature must be added at rank 0.
//
//   node development/scripts/check-feature-ranks.mjs <repoRoot> <feature-ranks.json> [--features <dir>]
// Exit 0 = table and tree agree; exit 1 = every difference is listed on stderr.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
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

/** @param {unknown} value @returns {value is number} */
function isRank(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRankTable(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rankChange({ name, rank, baseRanks }) {
  if (!Object.hasOwn(baseRanks, name)) {
    return rank === 0 ? undefined : `new feature ${name} must start at rank 0 (found ${rank})`;
  }
  const before = baseRanks[name];
  return before === rank ? undefined : `changed rank for ${name}: ${before} -> ${rank}`;
}

/**
 * Compares the production feature folders with the rank table and any supplied base table.
 * @param {{ featuresDir: string; ranks: Record<string, unknown>; tableName?: string }} required
 * @param {{ baseRanks?: Record<string, number> }} [optional]
 * @returns {{ production: number; problems: string[] }}
 */
export function checkFeatureRanks(required, { baseRanks } = {}) {
  const { featuresDir, ranks } = required;
  const folders = fs.readdirSync(featuresDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const production = folders.filter((name) => hasProductionCode({ dir: path.join(featuresDir, name), relativeDir: "" }));
  const tableName = required.tableName ?? "the rank table";
  const problems = production.filter((name) => !Object.hasOwn(ranks, name))
    .map((name) => `unranked feature: ${name} (add it to ${tableName})`);
  for (const [name, rank] of Object.entries(ranks)) {
    const exists = production.includes(name);
    if (!exists) problems.push(`stale rank entry: ${name} (${staleReason({ folders, name })})`);
    if (!isRank(rank)) {
      problems.push(`bad rank for ${name}: ${JSON.stringify(rank)} (a rank is a non-negative integer)`);
    } else if (exists && baseRanks) {
      const problem = rankChange({ name, rank, baseRanks });
      if (problem) problems.push(problem);
    }
  }
  return { production: production.length, problems };
}

function main({ argv, baseRef }) {
  const [repoRoot, ranksFile, ...rest] = argv;
  if (!repoRoot || !ranksFile) {
    console.error("usage: node check-feature-ranks.mjs <repoRoot> <feature-ranks.json> [--features <dir>]");
    return 2;
  }
  const featuresRelative = rest[0] === "--features" ? rest[1] : "apps/website/src/features";
  const ranks = JSON.parse(fs.readFileSync(ranksFile, "utf8"));
  if (!isRankTable(ranks)) {
    console.error("The feature rank table must be a JSON object.");
    return 1;
  }
  const file = path.relative(repoRoot, ranksFile).split(path.sep).join("/");
  const baseRanks = debtAtBase({ root: repoRoot, file }, { baseRef });
  if (!isRankTable(baseRanks) || !Object.values(baseRanks).every(isRank)) {
    console.error("The feature rank table at the base must contain only non-negative integer ranks.");
    return 1;
  }
  const result = checkFeatureRanks({ featuresDir: path.join(repoRoot, featuresRelative), ranks, tableName: ranksFile }, { baseRanks });
  for (const problem of result.problems) console.error(problem);
  console.log(`${result.production} feature folders with production code; ${result.problems.length} problem(s)`);
  return result.problems.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exit(main({ argv: process.argv.slice(2), baseRef: process.env.TOVU_DEBT_BASE_REF }));
}
