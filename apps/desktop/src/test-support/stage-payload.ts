import { createNodePackagingFilesystem, stagePayloadFiles } from "@jini-ai/devops/packaging/electron";
import { STAGED_SHELLS } from "../stage-payload-lib.ts";

const fs = createNodePackagingFilesystem({});
export function copyTestPayload({ repoRoot, outDir }: { repoRoot: string; outDir: string }, _options = {}): void {
  stagePayloadFiles({ repoRoot, outDir, fs, relativePaths: ["package.json", "dist", ...STAGED_SHELLS.map(shell => shell.relative)] });
}
