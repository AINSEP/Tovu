import { dirname, join } from "node:path";
import { databaseFile } from "@jini-ai/db/kernel";
import { openSqliteFileKernel, openSqliteSnapshot } from "#src/platform/db/kernel/drivers/sqlite";
import { contentKernel } from "#src/platform/db/content-kernel";
import { computeCoreTableCopyOrder, DERIVED_OBJECTS } from "#src/platform/db/migration/manifest";
import * as schema from "#src/platform/db/schema.postgres";
import { captureSqliteBackupBytes, openSqliteSnapshotSource } from "@jini-ai/db/transfer";
import { siteTempRoot, SITE_TEMP_PREFIXES } from "#src/platform/temp/site-temp-roots";
import { planSnapshotTables, planChatSnapshotTables, type CoreTableCatalogPorts } from "#src/features/database-transfer/table-catalog";
import type { DatabaseTransferAdapters, DatabaseTransferToolDeps } from "#src/features/database-transfer/tool-registrations";

/** Bind this build's trusted schema and copy order for the transfer and schema fixtures. */
export function createCoreTableCatalog(_required = {}, _optional = {}): CoreTableCatalogPorts {
  return {
    schema: schema as unknown as CoreTableCatalogPorts["schema"],
    copyOrder: computeCoreTableCopyOrder,
    derivedNames: new Set(DERIVED_OBJECTS.map(object => object.name)),
  };
}

/** Bind trusted host metadata and native snapshot handles; feature policy stays driver-free. */
export function createDatabaseTransferAdapters(_required = {}, _optional = {}): DatabaseTransferAdapters {
  const catalog = createCoreTableCatalog({});
  return {
    openSource: bytes => openSqliteSnapshotSource({ bytes, open: data => openSqliteSnapshot({ data }) }),
    catalog: (name, source) => name === "chat" ? planChatSnapshotTables(source) : planSnapshotTables({ source, catalog }),
    captureChatSnapshot,
  };
}

/** Back up the caller's open chat handle in the host-owned temporary root. */
export function captureChatBackup({ source }: Pick<Parameters<typeof captureSqliteBackupBytes>[0], "source">): Promise<Buffer> {
  return captureSqliteBackupBytes({ source, tempDirPrefix: SITE_TEMP_PREFIXES.transferChat }, { withTempRoot: siteTempRoot({ prefix: SITE_TEMP_PREFIXES.transferChat }) });
}

/** Read-only online backup of the exact configured chat DB; never create a missing source. */
async function captureChatSnapshot(deps: Pick<DatabaseTransferToolDeps, "db" | "databaseTransferChatSnapshot">, _optional = {}): Promise<Buffer> {
  if (deps.databaseTransferChatSnapshot) return deps.databaseTransferChatSnapshot();
  const contentPath = deps.db === undefined ? null : await databaseFile({ kernel: contentKernel({ store: deps.db }) });
  if (contentPath === null) throw new Error("the chat snapshot source is not wired");
  const path = process.env.TOVU_CHAT_DB ?? join(dirname(contentPath), "chat.db");
  const source = openSqliteFileKernel({ filePath: path }, { readOnly: true });
  try {
    return await captureChatBackup({ source });
  } finally {
    await source.close();
  }
}
