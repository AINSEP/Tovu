import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const FILE = "development/parity/tool-coverage-exceptions.json";
// The owner approved seeding on this exact main revision, which predates the gate.
const BOOTSTRAP = "7de0f3e4ff660f9f7e7dbaa386c5a0c31e3cf988";
type Tool = { id: string; unavailable?: string };

function readIds(json: string, file: string): Set<string> {
  const entries: unknown = JSON.parse(json);
  if (!Array.isArray(entries) || entries.some(id => typeof id !== "string" || !id.trim()) || new Set(entries).size !== entries.length) {
    throw new Error(`Expected unique tool IDs in ${file}`);
  }
  return new Set(entries as string[]);
}

function outcomes(root: string): Set<string> {
  const dir = path.join(root, "development/coverage/tool-evidence");
  if (!existsSync(dir)) return new Set();
  return new Set(readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".json"))
    .flatMap(name => [...readIds(readFileSync(path.join(dir, name), "utf8"), name)]));
}

export function coverageProblems({ tools, covered, exceptions, base }: {
  tools: readonly Tool[]; covered: ReadonlySet<string>; exceptions: ReadonlySet<string>; base: ReadonlySet<string>;
}): string[] {
  const executable = new Set(tools.filter(tool => !tool.unavailable).map(tool => tool.id));
  return [
    ...[...executable].filter(id => !covered.has(id) && !exceptions.has(id)).map(id => `no outcome evidence: ${id}`),
    ...[...exceptions].filter(id => !base.has(id)).map(id => `new exception: ${id}`),
    ...[...exceptions].filter(id => !executable.has(id) || covered.has(id)).map(id => `stale exception: ${id}`),
  ];
}

export function checkToolOutcomeCoverage({ root, tools, baseRef, seed }: {
  root: string; tools: readonly Tool[]; baseRef: string; seed: boolean;
}): string[] {
  const covered = outcomes(root);
  const exceptionsPath = path.join(root, FILE);
  const git = (args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const ref = /^0{40}$/.test(baseRef) ? "refs/remotes/origin/main" : baseRef;
  const baseSha = git(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
  const uncovered = tools.filter(tool => !tool.unavailable && !covered.has(tool.id)).map(tool => tool.id).sort();
  if (seed) {
    if (baseSha !== BOOTSTRAP || existsSync(exceptionsPath)) throw new Error("Tool exceptions can only be seeded once from the approved main revision");
    writeFileSync(exceptionsPath, JSON.stringify(uncovered, null, 2) + "\n", { flag: "wx" });
  }
  const exceptions = readIds(readFileSync(exceptionsPath, "utf8"), FILE);
  const base = baseSha === BOOTSTRAP ? new Set(uncovered) : readIds(git(["show", `${baseSha}:${FILE}`]), `${baseSha}:${FILE}`);
  const problems = coverageProblems({ tools, covered, exceptions, base });
  for (const tool of tools) console.log(`${tool.id}\t${tool.unavailable ? `unavailable: ${tool.unavailable}` : covered.has(tool.id) ? "tested" : exceptions.has(tool.id) ? "todo" : "untested"}`);
  const unavailable = tools.filter(t => t.unavailable).length;
  console.log(`Tool coverage: ${tools.length - unavailable} executable, ${unavailable} unavailable, ${exceptions.size} exceptions (target 0).`);
  return problems;
}
