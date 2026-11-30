import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { collectSeedInventory } from "../e2e/support/seed-packaging-inventory.mjs";
import { runSeedPackagingProof } from "../e2e/support/seed-packaging-proof.js";

/** Explicit CLI only; importing the module neither scans site files nor starts Docker. */
export async function runSeedPackagingCommand(
  { args }: { args: string[] }, { prove = runSeedPackagingProof }: { prove?: typeof runSeedPackagingProof } = {},
): Promise<{ passed: boolean; output: string }> {
  const [image, directory, sitesDirectory, ...extra] = args;
  if (!image || !directory || extra.length) {
    throw new Error("Usage: prove-seed-packaging.ts <built-image> <evidence-directory> [build-context-sites-directory]");
  }
  const runId = randomUUID(), output = resolve(directory, runId);
  await mkdir(output, { recursive: true, mode: 0o700 });
  let resultSaved = false;
  const record = async (data: Record<string, unknown>) => {
    const phase = data.phase;
    if (!["image", "masked", "result"].includes(String(phase))) throw new Error("Seed proof evidence has an unknown phase");
    await writeFile(resolve(output, `${phase}.json`), JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    if (phase === "result") resultSaved = true;
  };
  let started = false;
  try {
    const expected = await collectSeedInventory({ directory: resolve(sitesDirectory ?? resolve(import.meta.dirname, "../../sites")) });
    const inspectorSource = await readFile(resolve(import.meta.dirname, "../e2e/support/seed-packaging-inventory.mjs"), "utf8");
    started = true;
    const result = await prove({ image, runId, expected, inspectorSource, record });
    return { passed: result.passed, output };
  } catch {
    if (!resultSaved) await record({ phase: "result", runId, passed: false,
      failureStage: started ? "proof-setup-or-evidence" : "source-inputs", cleanupOk: !started,
      containers: started ? ["image", "masked"].map(phase => `tovu-seed-proof-${runId}-${phase}`) : [] });
    throw new Error(`Seed packaging proof could not finish; check stock seed inputs and evidence at ${output}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSeedPackagingCommand({ args: process.argv.slice(2) }).then(result => {
    console.log(`Seed packaging proof ${result.passed ? "passed" : "failed"}; evidence: ${result.output}`);
    if (!result.passed) process.exitCode = 1;
  }).catch(error => {
    console.error(error instanceof Error ? error.message : "Seed packaging proof failed before evidence was available; check CLI arguments");
    process.exitCode = 1;
  });
}
