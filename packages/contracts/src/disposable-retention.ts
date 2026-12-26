export const DISPOSABLE_RETENTION = { namespace: "core.storage", key: "disposableRetentionDays" } as const;
export const DEFAULT_DISPOSABLE_RETENTION_DAYS = 60;
export const DAY_MS = 86_400_000;

// Nonpositive ages other than the explicit off value could select every file at once.
export function parseDisposableRetentionDays({ value }: { value: unknown }, _optional = {}): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || !Number.isSafeInteger(value * DAY_MS)) return undefined;
  return value;
}
