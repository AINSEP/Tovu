import { type ContentKernel, schemaErasedKernel } from "../../platform/db/content-kernel.js";
import type { ContentDb } from "../../platform/db/sqlite/content-db.js";
import { keepStoredRevocation } from "../../platform/db/keep-stored-revocation.js";
import {
  type MemberSessionSqlRequired,
  type MemberTables,
} from "@jini-ai/user-management/members/repo";

/** This site's member table names (the Jini adapters have no default). */
const MEMBER_TABLES: MemberTables = {
  members: "members",
  memberTiers: "member_tiers",
  memberSubscriptions: "member_subscriptions",
  memberSessions: "member_sessions",
  memberMagicTokens: "member_magic_tokens",
  memberConsents: "member_consents",
  memberRevisions: "member_revisions",
  memberExternalIdentities: "member_external_identities",
};

/**
 * The constructor object every member SQL repo takes on this site: the schema-erased kernel of the
 * connection (any dialect), this site's table names and its one-way session revocation rule (shared
 * with the principal session table, so it stays a platform helper).
 * @example new SqlMemberRepo(memberSqlDeps({ store: kernel }))
 */
export function memberSqlDeps({ store }: { store: ContentKernel | ContentDb }, _optional: Record<string, never> = {}): MemberSessionSqlRequired {
  return {
    kernel: schemaErasedKernel({ store }),
    tables: MEMBER_TABLES,
    // MEMBER_TABLES.memberSessions is the only table these repos pass to the rule.
    keepStoredRevocation: ({ table }) => keepStoredRevocation({ table: table as "member_sessions" }),
  };
}
