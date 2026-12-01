/**
 * @file Newsletter SQL host inputs: the migrated campaign pair, declared newsletter tables,
 * and the identity/sequence-only campaign body reporter. Jini owns the query classes.
 */

import { type ContentKernel, schemaErasedKernel } from "../../platform/db/content-kernel.js";
import type { ContentDb } from "../../platform/db/sqlite/content-db.js";
import { NEWSLETTER_TABLE_NAMES } from "@jini-ai/user-management/newsletter/data-module-manifest";
import type { CampaignBodyReporter, NewsletterSqlTables } from "@jini-ai/user-management/newsletter/repo.rows";

/** This site's newsletter table names (the Jini adapters have no default): the migrated campaign pair plus the dataModule tables. */
const NEWSLETTER_SQL_TABLES: NewsletterSqlTables = {
  campaigns: "newsletter_campaigns",
  campaignRevisions: "newsletter_campaign_revisions",
  ...NEWSLETTER_TABLE_NAMES,
};

/** This site's unreadable-revision log line (the Jini campaign repo has no console default). Identity/sequence only. */
const logUnreadableCampaignBody: CampaignBodyReporter = ({ campaignId, seq }) =>
  console.warn(`[newsletter] Cannot read campaign ${campaignId} body (seq=${seq}). Open the campaign and restore a valid revision.`);

/** The shared constructor object every binding passes: this connection's schema-erased kernel and the site's tables. */
export function newsletterSqlDeps({ store }: { store: ContentKernel | ContentDb }, _optional: Record<string, never> = {}) {
  return { kernel: schemaErasedKernel({ store }), tables: NEWSLETTER_SQL_TABLES, onUnreadableBody: logUnreadableCampaignBody };
}
