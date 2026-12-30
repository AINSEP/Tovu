import { sql } from "kysely";
import { SCOPE_BIT } from "@jini-ai/core/settings";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import type { MigrationStep } from "@jini-ai/core/contracts/storage";

const coordinate = sql`owner_kind = 'core' AND workspace_id IS NULL AND namespace = 'core.execution' AND key = 'byok.harness'`;
const ids = sql`SELECT setting_id FROM setting_definitions WHERE ${coordinate}`;

export function personalByokHarness({ checksum }: { checksum: string }, _optional = {}): MigrationStep<KyselyKernel<unknown>> {
  return {
    id: "0053_personal_byok_harness",
    checksum,
    up: async kernel => {
      // A shared selection is not consent from each person. Keep the ledger audit history.
      await kernel.execute(sql`UPDATE setting_values_workspace SET state = 'cleared', value_json = NULL WHERE setting_id IN (${ids})`);
      await kernel.execute(sql`UPDATE setting_values_global SET state = 'cleared', value_json = NULL WHERE setting_id IN (${ids})`);
      await kernel.execute(sql`UPDATE setting_definitions SET scopes = ${SCOPE_BIT.user} WHERE ${coordinate} AND status = 'active'`);
    },
  };
}
