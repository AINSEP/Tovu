/**
 * @file Commerce's operator attention list: this site's unknown payments and unresolved quarantine,
 * as order references, read on demand from the payments ledger. Split out of `commerce.ts`, which
 * binds it into the commerce runtime's `needsAttention`.
 */
import type { LedgerTx, LedgerKeyScope, QuarantineRecord } from "@jini-ai/commerce/payments/kernel";
import type { sqlPaymentsLedger } from "@jini-ai/commerce/payments/ledger/sql";

async function quarantinedOrder({ tx, scope, row }: { tx: LedgerTx; scope: LedgerKeyScope; row: QuarantineRecord }, required: { siteId: string }): Promise<string | null> {
  const payment = row.paymentId ? await tx.getPayment({ ...scope, id: row.paymentId }) : null;
  if (payment) return payment.siteId === required.siteId ? payment.reference : null;
  if (row.subject !== 'order-projection') return null;
  // Only this host's projection quarantine carries a trusted site identity.
  try {
    const evidence = JSON.parse(row.evidenceJson) as { siteId?: unknown; reference?: unknown };
    return evidence.siteId === required.siteId && typeof evidence.reference === 'string' ? evidence.reference : null;
  } catch { return null; }
}

/** This site's unknown-payment references, paging past other sites' rows so they cannot use up the ten-row budget. */
async function siteUnknownReferences({ tx, scope, unconfirmedBefore }: { tx: LedgerTx; scope: LedgerKeyScope; unconfirmedBefore: number }, required: { siteId: string }): Promise<string[]> {
  const found: string[] = [];
  for (let after: { updatedAt: number; id: string } | undefined; ;) {
    const page = await tx.listUnknownPayments({ updatedBefore: Number.MAX_SAFE_INTEGER, unconfirmedBefore, limit: 10 }, after ? { scope, after } : { scope });
    for (const row of page) if (row.siteId === required.siteId) found.push(row.reference);
    const last = page.at(-1);
    if (found.length >= 10 || page.length < 10 || !last) return found.slice(0, 10);
    after = { updatedAt: last.updatedAt, id: last.id };
  }
}

export function createCommerceAttentionReader(required: { siteId: string; workspaceId: string }, { storage, ledger, sharedDeps }: {
  storage: { readonly storageReady: boolean }; ledger: ReturnType<typeof sqlPaymentsLedger>;
  sharedDeps: { now(): number };
}) {
  /** Four bounded scans on demand, plus at most twenty quarantined-payment lookups; never polls. */
  return async function needsAttention(): Promise<string[]> {
    if (!storage.storageReady) return [];
    const result = new Set<string>();
    await ledger.transaction({ fn: async tx => {
      for (const mode of ['test', 'live'] as const) {
        const scope = { workspaceId: required.workspaceId, mode };
        const references = await siteUnknownReferences({ tx, scope, unconfirmedBefore: sharedDeps.now() - 25 * 60 * 60_000 }, required);
        references.forEach(reference => result.add(reference));
        const quarantine = await tx.listQuarantine(scope, { unresolvedOnly: true, limit: 10 });
        for (const row of quarantine) {
          const orderId = await quarantinedOrder({ tx, scope, row }, required);
          if (orderId) result.add(orderId);
        }
      }
    } });
    return [...result].slice(0, 10);
  };
}
