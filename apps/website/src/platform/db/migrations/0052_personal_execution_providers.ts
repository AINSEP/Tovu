import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import type { MigrationStep } from "@jini-ai/core/contracts/storage";

export const PERSONAL_EXECUTION_PROVIDERS_STATEMENTS = [
  "DROP INDEX secrets_vault_personal",
  "CREATE UNIQUE INDEX secrets_vault_personal_provider ON secrets_vault(workspace_id, kind, principal_id, (provider IS NULL), coalesce(provider, '')) WHERE kind = 'personal-execution'",
  // Keep the existing identity and sealed envelope. Only the active selection changes.
  "UPDATE secrets_vault SET is_default = true WHERE kind = 'personal-execution'",
  "CREATE UNIQUE INDEX secrets_vault_personal_active ON secrets_vault(workspace_id, kind, principal_id) WHERE kind = 'personal-execution' AND is_default = true",
] as const;

export function personalExecutionProviders({ checksum }: { checksum: string }, _optional = {}): MigrationStep<KyselyKernel<unknown>> {
  return {
    id: "0052_personal_execution_providers",
    checksum,
    up: async kernel => {
      for (const statement of PERSONAL_EXECUTION_PROVIDERS_STATEMENTS) await kernel.execute(sql.raw(statement));
    },
  };
}
