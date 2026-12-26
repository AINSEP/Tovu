import { useMemo, useState } from "react";
import type { StorageClient, StorageReport } from "@jini-ai/admin/screens/storage/api/storage-api";
import { formatBytes, useWiredStorage } from "@jini-ai/admin/screens/storage/hooks/use-storage.hooks";
import { LOW_SPACE_NOTICE } from "./storage-i18n";

/** The website adds this while its volume is nearly full (`features/storage/low-space.ts`). */
type SpaceReport = StorageReport & { readonly lowSpace?: { readonly freeBytes: number } };

/**
 * Jini's storage state, with the low-disk warning in the panel's status line. A message the screen
 * already has there (a failed request, a stopped clean-up) wins, so it is never hidden.
 */
export function useStorageWithSpaceWarning(required: Parameters<typeof useWiredStorage>[0], _optional: Record<string, never> = {}): ReturnType<typeof useWiredStorage> {
  const [freeBytes, setFreeBytes] = useState<number>();
  const { client, locale, t } = required;
  // Jini reloads when the client's identity changes, so the watching client is made once.
  const watched = useMemo<StorageClient>(() => ({
    ...client,
    report: async (...args) => {
      const report: SpaceReport = await client.report(...args);
      setFreeBytes(report.lowSpace?.freeBytes);
      return report;
    },
  }), [client]);
  const storage = useWiredStorage({ ...required, client: watched }, {});
  if (freeBytes === undefined || storage.notice !== undefined) return storage;
  return { ...storage, notice: t({ locale, key: LOW_SPACE_NOTICE }).replace("{free}", formatBytes({ bytes: freeBytes, locale, t })) };
}
