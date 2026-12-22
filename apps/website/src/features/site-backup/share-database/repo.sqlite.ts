import { sql } from "kysely";
import { statfs, writeFile } from "node:fs/promises";
import type { TransformParams } from "@jini-ai/core/contracts/site/cms-media";
import { listTables, listColumns } from "@jini-ai/db/kernel";
import { declareDataModule } from "@jini-ai/db/data-modules";
import { sqliteKernel, sqliteClientOf, sqliteConnectionOf, closeSqliteConnection } from "@jini-ai/db/kernel/sqlite";
import { createShareDatabaseProjection, type ShareProjectionHost } from "@jini-ai/devops/backup/site/share-database/projection";
import { processIncidentReporter } from "#src/platform/observability/process-incident-reporter";
import { schemaErasedKernel } from "#src/platform/db/content-kernel";
import { siteTempRoot, SITE_TEMP_PREFIXES } from "#src/platform/temp/site-temp-roots";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { PUBLISHABLE_SETTINGS } from "#src/contracts/core/settings-vocabulary";
import { backfillPostSearchIndex } from "@jini-ai/cms/posts/sql";
import { SHARE_LIMITS } from "@tovu/contracts/site-share-limits";
import { SHARE_TABLES, SHARE_LEGACY_PRIVATE_TABLES } from "#src/features/site-backup/share-policy";
import { computeBlobStorageKey, documentContentType } from "@jini-ai/cms/media";
import { openSqliteFileKernel } from "../../../platform/db/kernel/drivers/sqlite.js";
import { CHAT_TABLE_NAMES } from "../../../platform/db/sqlite/chat-orphan-check.js";
import { openContentDb } from "../../../platform/db/sqlite/content-db.js";

const host: ShareProjectionHost = {
  reporter: processIncidentReporter,
  deps: {
    listTables: required => listTables(required as unknown as Parameters<typeof listTables>[0]),
    listColumns: required => listColumns(required as unknown as Parameters<typeof listColumns>[0]),
    // Forward the optional ports: `report` is the only place the database's own error text reaches the incident record.
    declareDataModule: (required, optional?: Parameters<typeof declareDataModule>[1]) => declareDataModule(required as unknown as Parameters<typeof declareDataModule>[0], optional),
    sqliteKernel: required => sqliteKernel(required) as unknown as ReturnType<ShareProjectionHost["deps"]["sqliteKernel"]>,
    sqliteClientOf: required => sqliteClientOf(required) as unknown as ReturnType<ShareProjectionHost["deps"]["sqliteClientOf"]>,
    sqliteConnectionOf: required => sqliteConnectionOf(required as unknown as Parameters<typeof sqliteConnectionOf>[0]) as ReturnType<ShareProjectionHost["deps"]["sqliteConnectionOf"]>,
    closeSqliteConnection,
  },
  SHARE_TABLES: [...SHARE_TABLES], SHARE_LEGACY_PRIVATE_TABLES, SHARE_LIMITS, CHAT_TABLE_NAMES: [...CHAT_TABLE_NAMES], PUBLISHABLE_SETTINGS,
  databaseCapMessage: "Database exceeds the 300 MiB cap.", insufficientStorageMessage: "Insufficient private staging space for this database share.",
  computeBlobStorageKey, documentContentType, redactSecretShapes,
  tempRoot: siteTempRoot({ prefix: SITE_TEMP_PREFIXES.shareProjection }),
  statfs, writeFile,
  openSqliteFileKernel: (required, optional) => openSqliteFileKernel<Record<string, Record<string, unknown>>>(required, optional),
  openContentDb,
  backfillPostSearchIndex, sql,
  schemaErasedKernel: ({ store }) => schemaErasedKernel({ store: store as Parameters<typeof schemaErasedKernel>[0]["store"] }),
};

export const { sanitizeShareDatabase, rewriteArchiveMedia, prepareSharePluginTables, refuseUnknownShareTables } = createShareDatabaseProjection<TransformParams>({
  host,
  archiveMediaTempRoot: siteTempRoot({ prefix: SITE_TEMP_PREFIXES.archiveMedia }),
}, {});
