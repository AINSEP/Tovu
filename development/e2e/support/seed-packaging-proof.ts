import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import type { SeedFile, SeedInventory } from "./seed-packaging-inventory.mjs";

type DockerCommand = (required: { args: string[] }) => Promise<string>;
type Phase = "image" | "masked";
interface ProofInput {
  image: string; runId: string; expected: SeedInventory; inspectorSource: string;
  record: (data: Record<string, unknown>) => Promise<void>;
}
interface ProofResult {
  phase: "result"; passed: boolean; imageId: string; containers: string[]; cleanupOk: boolean;
  failureStage?: "image-inspect" | Phase | "cleanup";
}
const SITES = "/workspace/Tovu/sites";
const STOCK = "/workspace/Tovu/dist/content/seed-sites";

/** Inspect only final Tovu stock packaging. The normal site server is never started. */
export async function runSeedPackagingProof(
  input: ProofInput, { docker = dockerCommand }: { docker?: DockerCommand } = {},
): Promise<ProofResult> {
  validateInput({ input });
  const label = `tovu-seed-proof=${input.runId}`;
  const containers = ["image", "masked"].map(phase => `tovu-seed-proof-${input.runId}-${phase}`);
  const result: ProofResult = { phase: "result", passed: false, imageId: "", containers, cleanupOk: false };
  let stage: ProofResult["failureStage"] = "image-inspect";
  try {
    const imageId = await docker({ args: ["image", "inspect", "--format", "{{.Id}}", input.image] });
    if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) throw new Error("Seed proof needs a pinned image ID");
    result.imageId = imageId;
    for (const phase of ["image", "masked"] as const) {
      stage = phase;
      await inspectPhase({ input, docker, phase, imageId: result.imageId, label, container: containers[phase === "image" ? 0 : 1] });
    }
    result.passed = true;
  } catch { result.failureStage = stage; }
  result.cleanupOk = await cleanupContainers({ docker, label, containers });
  if (!result.cleanupOk) {
    result.passed = false;
    result.failureStage ??= "cleanup";
  }
  await input.record({ ...result });
  return result;
}

async function inspectPhase({ input, docker, phase, imageId, label, container }: {
  input: ProofInput; docker: DockerCommand; phase: Phase; imageId: string; label: string; container: string;
}, _optional = {}): Promise<void> {
  // Supply the inspector as source: it is intentionally excluded from the production image's
  // build context, and no client-local bind mount should be required by a remote Docker daemon.
  const script = `${input.inspectorSource}\nconsole.log(JSON.stringify(await inspectSeedImage(${JSON.stringify({ stockDirectory: STOCK, sitesDirectory: SITES })})));`;
  const args = ["run", "--rm", "--pull", "never", "--name", container, "--label", label,
    "--network", "none", "--read-only", "--entrypoint", "node"];
  if (phase === "masked") args.push("--mount", `type=tmpfs,destination=${SITES},readonly`);
  let observation: Record<string, unknown> = { phase, imageId, matches: false, inventoryReadOk: false };
  try {
    const output = await docker({ args: [...args, imageId, "--input-type=module", "--eval", script] });
    observation = { phase, imageId, ...compareObservation({ output, expected: input.expected }) };
  } catch { /* A failed inspector retains a redacted phase verdict and still reaches cleanup. */ }
  await input.record(observation);
  if (!observation.matches) throw new Error(`Seed packaging ${phase} did not match build inputs; inspect phase verdicts`);
}

function compareObservation({ output, expected }: { output: string; expected: SeedInventory }, _optional = {}) {
  const value = objectRecord({ value: JSON.parse(output) });
  const actual = { value: value?.inventory };
  if (!value || typeof value.sitesEmpty !== "boolean" || !isInventory(actual)) {
    throw new Error("Seed inspector returned an invalid inventory; response details withheld");
  }
  const expectedDigest = inventoryDigest({ inventory: expected });
  const actualDigest = inventoryDigest({ inventory: actual.value });
  return { matches: value.sitesEmpty && expectedDigest === actualDigest, inventoryReadOk: true,
    sitesEmpty: value.sitesEmpty, expectedDigest, actualDigest, expectedFiles: expected.files.length,
    actualFiles: actual.value.files.length, expectedSites: expected.siteCount, actualSites: actual.value.siteCount };
}

function inventoryDigest({ inventory }: { inventory: SeedInventory }, _optional = {}): string {
  // Only canonical fields enter the digest; arbitrary image output never reaches saved evidence.
  const files = inventory.files.map(({ path, size, sha256 }) => ({ path, size, sha256 }))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return createHash("sha256").update(JSON.stringify({ siteCount: inventory.siteCount, files })).digest("hex");
}

function isInventory(required: { value: unknown }, _optional = {}): required is { value: SeedInventory } {
  const value = objectRecord(required);
  if (!value) return false;
  return typeof value.siteCount === "number" && Number.isSafeInteger(value.siteCount) && value.siteCount > 0
    && Array.isArray(value.files) && value.files.length > 0 && value.files.every(file => isSeedFile({ value: file }));
}

function isSeedFile(required: { value: unknown }, _optional = {}): required is { value: SeedFile } {
  const value = objectRecord(required);
  if (!value) return false;
  return isStockPath({ value: value.path })
    && typeof value.size === "number" && Number.isSafeInteger(value.size) && value.size >= 0
    && typeof value.sha256 === "string" && /^[a-f0-9]{64}$/.test(value.sha256);
}

function isStockPath({ value }: { value: unknown }, _optional = {}): boolean {
  return typeof value === "string" && value.length > 0 && !value.includes("\\")
    && value.split("/").every(part => part !== "" && part !== "." && part !== "..");
}

function objectRecord({ value }: { value: unknown }, _optional = {}): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : undefined;
}

function validateInput({ input }: { input: ProofInput }, _optional = {}): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/.test(input.image)) throw new Error("Seed proof requires a local Docker image reference");
  if (!/^[a-z0-9][a-z0-9-]{0,50}$/.test(input.runId)) throw new Error("Seed proof requires a portable run ID");
  if (!isInventory({ value: input.expected })) throw new Error("Seed proof requires nonempty stock seed inputs");
}

async function cleanupContainers({ docker, label, containers }: {
  docker: DockerCommand; label: string; containers: string[];
}, _optional = {}): Promise<boolean> {
  let present: Set<string>;
  try {
    const names = await docker({ args: ["container", "ls", "--all", "--filter", `label=${label}`, "--format", "{{.Names}}"] });
    present = new Set(names.split("\n"));
  } catch { return false; }
  let ok = true;
  for (const name of containers.filter(name => present.has(name))) {
    // -v also removes the anonymous sites volume Docker creates for the image's VOLUME.
    try { await docker({ args: ["rm", "--force", "--volumes", name] }); }
    catch { ok = false; }
  }
  return ok;
}

async function dockerCommand({ args }: { args: string[] }, _optional = {}): Promise<string> {
  try {
    const result = await promisify(execFile)("docker", args, { timeout: 120_000, maxBuffer: 16_777_216 });
    return result.stdout.trim();
  } catch {
    throw new Error(`Seed packaging Docker ${args[0]} failed or timed out; command details withheld`);
  }
}
