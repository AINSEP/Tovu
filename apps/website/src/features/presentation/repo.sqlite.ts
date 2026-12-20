import { SqlPresentationSettingsRepo } from "@jini-ai/cms/presentation/sql";
import { type ContentKernel, contentKernel, schemaErasedKernel } from "../../platform/db/content-kernel.js";
import { ApprovalChangedError } from "@jini-ai/core";
import type { PresentationSettingsRecord } from "@jini-ai/cms/presentation";
import type { ContentDb } from "../../platform/db/sqlite/content-db.js";

/** Tovu owns the persisted table name. */
const PRESENTATION_TABLES = { presentationSettings: "presentation_settings" } as const;

/**
 * @file The presentation-settings repo on a site's SQLite `content.db`: {@link SqlPresentationSettingsRepo}
 * (the one Kysely query body, in Jini `@jini-ai/cms/presentation/sql`). Kept as a named class so existing call sites
 * that construct it from the content db handle stay as they are.
 */
/** The presentation-settings repo for `kernel`. */
export class SqlitePresentationSettingsRepo extends SqlPresentationSettingsRepo {
  private readonly content: ContentKernel;
  /** @param store - The connection's kernel, or the content db handle it is derived from. */
  constructor({ store }: { store: ContentKernel | ContentDb }) {
    const content = contentKernel({ store });
    super({ kernel: schemaErasedKernel({ store: content }), tables: PRESENTATION_TABLES }, {});
    this.content = content;
  }

  /** Lock and compare the presentation row in the same transaction that applies the switch.
   * A matched no-op update acquires the writer lock in both SQLite and Postgres. */
  async withCurrentSelection<T>(
    { expected, run }: { expected: PresentationSettingsRecord; run(): Promise<T> },
    _options: Record<string, never> = {},
  ): Promise<T> {
    return this.content.transaction(async () => {
      const locked = await this.content.run(db => db
        .updateTable(PRESENTATION_TABLES.presentationSettings)
        .set({ updated_at: expected.updatedAt })
        .where("workspace_id", "=", expected.workspaceId)
        .where("active_theme_id", "=", expected.activeThemeId)
        .where("updated_at", "=", expected.updatedAt)
        .executeTakeFirst());
      if (locked.numUpdatedRows !== 1n) throw new ApprovalChangedError();
      return run();
    });
  }
}
