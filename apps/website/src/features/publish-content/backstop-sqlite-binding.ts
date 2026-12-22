import type { RawBuilder } from "kysely";
import type { ContentKernel } from "../../platform/db/content-kernel.js";
import type { sqliteForeignKeyCheckedTransaction, sqliteTableInfo } from "@jini-ai/db/kernel/sqlite";
import type { RawRowPort } from "@jini-ai/cms/publish/transfer";
import { createRawRowSqlitePort as createWithPolicy } from "@jini-ai/cms/publish/content/sql/raw-row-sqlite";
import { BackstopRefusal } from "@jini-ai/cms/publish/content/backstop-refusal";
import { checkRawTable } from "#src/features/publish-content/backstop-policy";

/** node:sqlite throws while reading an integer a JavaScript number cannot hold, before Jini's own
 * row encoding can refuse it. Give that one failure the same refusal; rethrow every other one. */
function refuseUnsafeInteger({ error }: { error: unknown }, _optional: Record<string, never> = {}): never {
  if (error instanceof RangeError && (error as NodeJS.ErrnoException).code === "ERR_OUT_OF_RANGE") {
    throw new BackstopRefusal({ message: "This row contains a database value that cannot be sent safely." });
  }
  throw error;
}

/** Site content.db adapter, using Jini's storage kernel for transaction serialization (including
 * nested command gateways). It never opens a second connection and does no schema installation. */
export function createRawRowSqlitePort({ kernel, tableInfo, checkedTransaction }: { kernel: ContentKernel; tableInfo: typeof sqliteTableInfo; checkedTransaction: typeof sqliteForeignKeyCheckedTransaction }, _optional: Record<string, never> = {}): RawRowPort {
  return createWithPolicy({
    kernel: {
      dialect: kernel.dialect,
      inTransaction: () => kernel.inTransaction(),
      query: async <Row>({ statement }: { statement: RawBuilder<unknown> }) => {
        try { return await kernel.query<Row>(statement.$castTo<Row>()); }
        catch (error) { return refuseUnsafeInteger({ error }); }
      },
      execute: ({ statement }) => kernel.execute(statement),
    },
    tableInfo: ({ table }) => tableInfo({ kernel, table }),
    checkedTransaction: ({ work, onViolation }) => checkedTransaction({ kernel, work, onViolation }),
    checkTable: (required) => checkRawTable(required) ?? undefined,
    copy: {
      notSqlite: "Send by hand currently requires a SQLite content database.",
      foreignKeyViolation: ({ table, rowid, parent }) => `Foreign key check failed: '${table}' row '${rowid}' points at a missing '${parent}' row; this send was rolled back.`,
    },
  });
}
