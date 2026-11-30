import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { createDockerFullSiteRuntime } from "../e2e/support/full-site-container-docker.js";
import { runFullSiteContainerProof } from "../e2e/support/full-site-container-proof.js";

/** Opt-in only: importing this module never starts Docker or accesses a site. */
async function main({ args }: { args: string[] }, _optional = {}): Promise<void> {
  const [image, directory, ...extra] = args;
  if (!image || !directory || extra.length) throw new Error("Usage: prove-full-site-container.ts <built-image> <evidence-directory>");
  const runId = randomUUID();
  const output = resolve(directory, runId);
  await mkdir(output, { recursive: true, mode: 0o700 });
  const fixturePath = resolve(import.meta.dirname, "../e2e/support/full-site-container-fixture.mjs");
  const { runtime, resources } = createDockerFullSiteRuntime({ image, runId, fixturePath });
  let passed = false;
  const phases: string[] = [];
  try {
    await runFullSiteContainerProof({ runtime, freshMarker: `deploy-fresh-${runId}`, repeatMarker: `deploy-repeat-${runId}`,
      record: async data => {
        const phase = String(data.phase);
        await writeFile(resolve(output, `${phase}.json`), JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
        phases.push(phase);
      } });
    passed = true;
  } finally {
    await writeFile(resolve(output, "result.json"), JSON.stringify({ runId, passed, phases, ...resources }, null, 2) + "\n", { mode: 0o600 });
    console.log(`Full-site container proof ${passed ? "passed" : "failed"}; evidence: ${output}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main({ args: process.argv.slice(2) }).catch(() => {
    console.error("Full-site container proof failed; inspect phase verdicts and cleanup status in the evidence directory");
    process.exitCode = 1;
  });
}
