import type { SandboxRenderInput } from "./worker-sandbox.js";

/** Both theme workers accept the same envelope; keep engine-specific errors at their callers. */
export function readSandboxRenderInput({ workerData }: { workerData: unknown }, _optional = {}): SandboxRenderInput | undefined {
  if (
    typeof workerData === "object" && workerData !== null &&
    typeof (workerData as { source?: unknown }).source === "string" &&
    typeof (workerData as { ctx?: unknown }).ctx === "object"
  ) return workerData as SandboxRenderInput;
  return undefined;
}
