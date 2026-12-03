import type { spawnSync } from "node:child_process";

export function debtAtBase(
  required: { root: string; file: string },
  optional?: { baseRef?: string; runGit?: typeof spawnSync },
): unknown;
