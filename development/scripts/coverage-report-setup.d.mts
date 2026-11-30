export interface CoverageSetupInput {
  suite: string; shard: string; directory: string; repo: string; executable: string; args: string[];
}
export interface SetupProcessInput {
  executable: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; stdout: number; stderr: number;
}
export interface SetupProcessResult {
  status: number | null; signal: string | null; error?: { code?: string; message?: string };
}
export function runCoverageSetup(input: CoverageSetupInput, options?: {
  runProcess?: (input: SetupProcessInput) => SetupProcessResult;
}): number;
