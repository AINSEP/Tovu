export function debtAtBase(
  required: { root: string; file: string },
  optional?: { baseRef?: string; defaultRef?: string },
): { ok: true; data: unknown } | { ok: false; problem: string };
