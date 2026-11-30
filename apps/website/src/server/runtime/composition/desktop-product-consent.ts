/** Tovu's install-level consent schema; site settings must never grant product reporting. */
import type { SqliteSyncClient, SqliteSyncOpener } from '@jini-ai/core/contracts/storage';
import type { ProductConsent } from '@tovu/contracts/product-telemetry';

export interface DesktopProductConsent extends ProductConsent { decidedAt: string | null }
interface ConsentRow { crashes: number; usage: number; installation_id: string | null; decided_at: string | null }
const OFF: ProductConsent = Object.freeze({ crashes: false, usage: false, installationId: null });

/** Query each event: WAL changes do not reliably change the main database file's mtime. */
export function readDesktopProductConsent({ db }: { db: SqliteSyncClient }, _optional = {}): DesktopProductConsent {
  const row = db.prepare<[], ConsentRow>(
    'SELECT crashes, usage, installation_id, decided_at FROM tovu_desktop_product_consent WHERE id = 1',
  ).get();
  if (!row || ![0, 1].includes(row.crashes) || ![0, 1].includes(row.usage)
    || !(row.installation_id === null || typeof row.installation_id === 'string')
    || !(row.decided_at === null || typeof row.decided_at === 'string')) {
    throw new Error('Desktop sharing consent in app.db is missing or invalid. Reporting is disabled.');
  }
  return { crashes: row.crashes === 1, usage: row.usage === 1, installationId: row.installation_id, decidedAt: row.decided_at };
}

/** Child-owned read-only connection. Failed reads deny this event; later events can retry repair.
 * No migration, directory creation, JSON fallback or cached permission is permitted here. */
export function createDesktopProductConsentReader({ filePath, open }: {
  filePath: string; open: SqliteSyncOpener;
}, _optional = {}) {
  let db: SqliteSyncClient | undefined;
  let disposed = false;
  const release = () => {
    const current = db; db = undefined;
    if (current?.open) current.close();
  };
  return {
    read: (): ProductConsent => {
      if (disposed) return OFF;
      try {
        db ??= open(filePath, { readonly: true, fileMustExist: true });
        const { crashes, usage, installationId } = readDesktopProductConsent({ db });
        return { crashes, usage, installationId };
      } catch {
        // A previously granted value must never survive a failed read, even if close also fails.
        try { release(); } catch { /* Reporting is already disabled for this event. */ }
        return OFF;
      }
    },
    close: (_required: Record<string, never>, _options = {}) => { disposed = true; release(); },
  };
}
