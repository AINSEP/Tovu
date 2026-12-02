/** Compatibility adapter; transaction/verification rationale now lives in @jini-ai/db/kernel/store-copy. */
import * as copy from "@jini-ai/db/kernel/store-copy";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { isVaultRestoreArtifact } from "#src/platform/db/vault-credential-inventory";
export const SITE_STORE_COPY_SCOPE: copy.StoreCopyScope = {
  schemas: ["public", "ai_chat"],
  // Migration ledgers are compared, never copied: both stores are already at head.
  ledgers: [{ schema: "public", name: "tovu_migrations" }, { schema: "ai_chat", name: "tovu_chat_migrations" }],
  // Migration restore copies stay in place; their ledger rows are not live site data.
  excludeTable: ({ name }, _options = {}) => isVaultRestoreArtifact({ table: name }),
};
export const nonEmptyTables = ({ kernel }: { kernel: KyselyKernel<unknown> }, _optional: Record<string, never> = {}) => copy.nonEmptyTables({ kernel, scope: SITE_STORE_COPY_SCOPE });
export const copyPgStore = ({ source, target }: { source: KyselyKernel<unknown>; target: KyselyKernel<unknown> }, optional: { onCopied?: () => Promise<void> } = {}) => copy.copyPgStore({ source, target, scope: SITE_STORE_COPY_SCOPE }, optional);
