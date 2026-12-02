/** Fixture bindings for Jini operations using the production host ports. */
import { collectCatalogSchemaTables, collectCatalogTransferTables, type TransferTable } from '@jini-ai/db/transfer';
import { jiniCatalog, type CoreTableCatalogPorts } from '../table-catalog.js';

/**
 * The core tables a copy carries, in foreign-key-safe order, logins and saved keys removed.
 *
 * @complexity O(tables + foreign keys).
 */
export function collectTransferTables({ catalog }: { catalog: CoreTableCatalogPorts }, _optional: Record<string, never> = {}): TransferTable[] {
  return collectCatalogTransferTables({ catalog: jiniCatalog({ catalog }) });
}

/**
 * EVERY table `schema.postgres.ts` declares, in the same foreign-key-safe order, nothing left out:
 * the full schema a fresh Postgres database is created with (`platform/db/__tests__/pg-content-schema.ts`, test support).
 *
 * @complexity O(tables + foreign keys).
 */
export function collectSchemaTables({ catalog }: { catalog: CoreTableCatalogPorts }, _optional: Record<string, never> = {}): TransferTable[] {
  return collectCatalogSchemaTables({ catalog: jiniCatalog({ catalog }) });
}

