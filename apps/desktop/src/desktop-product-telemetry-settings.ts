/** Tovu's app-wide sharing choices over the existing app.db owner. */
import { randomUUID } from 'node:crypto';
import type { SqliteSyncClient } from '@jini-ai/core/contracts/storage';
import { readDesktopProductConsent } from '../../website/src/server/runtime/composition/desktop-product-consent.ts';
import { productTelemetryPreferenceOf, type DesktopProductTelemetrySettings } from './product-telemetry-preference.ts';
import { desktopCopy } from './desktop-i18n.ts';

/** Import does not generate an identity or a decision. Only an explicit save may do that. */
export function importProductTelemetrySettings({ db, legacy }: {
  db: SqliteSyncClient; legacy: Record<string, unknown>;
}, _optional = {}): void {
  const value = productTelemetryPreferenceOf({ settings: legacy });
  db.prepare('INSERT INTO tovu_desktop_product_consent (id, crashes, usage, installation_id, decided_at) VALUES (1, ?, ?, ?, ?)')
    .run(Number(value.crashes), Number(value.usage), value.installationId, value.decidedAt);
}

/** Immediate lock preserves sibling switches and identity across independent desktop instances. */
export function productTelemetrySettingsHandle({ db, locale }: {
  db: SqliteSyncClient; locale: string;
}, { uuid = randomUUID, now = () => new Date().toISOString() }: { uuid?: () => string; now?: () => string } = {}): DesktopProductTelemetrySettings {
  const copy = desktopCopy({ locale }).appDatabase;
  return {
    readProductTelemetry: (_required, _options = {}) => {
      try { return readDesktopProductConsent({ db }); }
      catch (cause) { throw new Error(copy.open, { cause }); }
    },
    writeProductTelemetry: ({ patch }, _options = {}) => {
      try {
        if (typeof patch !== 'object' || patch === null || Array.isArray(patch) || Object.entries(patch).some(([key, value]) => !['crashes', 'usage'].includes(key) || typeof value !== 'boolean')) {
          throw new Error('Sharing choices must be boolean crash or usage switches');
        }
        return db.transaction(() => {
          const current = readDesktopProductConsent({ db });
          const crashes = patch.crashes ?? current.crashes;
          const usage = patch.usage ?? current.usage;
          const next = { crashes, usage, installationId: crashes || usage ? current.installationId ?? uuid() : null, decidedAt: now() };
          const result = db.prepare('UPDATE tovu_desktop_product_consent SET crashes = ?, usage = ?, installation_id = ?, decided_at = ? WHERE id = 1')
            .run(Number(crashes), Number(usage), next.installationId, next.decidedAt);
          if (Number(result.changes) !== 1) throw new Error('Desktop sharing consent row is absent');
          return next;
        }).immediate();
      } catch (cause) { throw new Error(copy.saveSharing, { cause }); }
    },
  };
}
