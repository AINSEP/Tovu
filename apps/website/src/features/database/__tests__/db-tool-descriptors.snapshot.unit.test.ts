import assert from "node:assert/strict";
import test from "node:test";
import { getDatabaseAgentToolCatalog } from "../agent-tools.js";
import { databaseTransferAgentToolCatalog } from "../../database-transfer/tool-registrations.js";

// The descriptor text below is Jini's catalog text (`@jini-ai/db/tools`). It was first captured from the
// pre-extraction catalogs and is re-pinned whenever Jini rewrites the catalog; change it only on purpose.
/** No arguments — shared by every parameterless read tool in this catalog. */
const NO_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [],
  properties: {},
} as const;

/** `database_query_timeline`'s filter — mirrors `features/database/timeline.ts`'s `getTimeline` filter shape and `routes/admin/database/timeline.ts`'s query-string parsing 1:1. */
const TIMELINE_QUERY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [],
  properties: {
    kind: { type: "string", description: "Filter by ledger row kind (e.g. 'core.migration', 'restore.executed'). Omit for all kinds." },
    outcome: { type: "string", description: "Filter by outcome (e.g. 'success', 'failure'). Omit for all outcomes." },
    fromDate: { type: "string", description: "ISO-8601 inclusive lower bound on createdAt. Omit for no lower bound." },
    toDate: { type: "string", description: "ISO-8601 inclusive upper bound on createdAt. Omit for no upper bound." },
    cursor: { type: "string", description: "Opaque pagination cursor from a previous call's own nextCursor. Omit to start from the newest row." },
    limit: { type: "integer", minimum: 1, maximum: 200, description: "Max rows to return. Server-capped at 200 regardless of what is requested; defaults to 50 when omitted." },
  },
} as const;

/** `backup_create_restore_point`'s input. `trigger` is deliberately NOT a model-settable field —
 * every agent-initiated restore point is stamped `trigger:'manual'` server-side regardless of what
 * is asked for, so the ledger's provenance trail cannot be mislabeled (e.g. as `'pre-migration-auto'`,
 * a value that is only ever true when the SYSTEM itself takes the snapshot). */
const CREATE_RESTORE_POINT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [],
  properties: {
    costAck: {
      type: "boolean",
      description:
        "Explicit cost acknowledgment. Required (must be true) only when this site's restore-point cost class is 'expensive'; ignored when 'cheap'. The call is refused with no override at all when cost class is 'unavailable' (ADR-041 §2 — no attestation override).",
    },
  },
} as const;


const PLAN_TOOL_ID = "database_transfer_plan";
const SET_DESTINATION_TOOL_ID = "database_transfer_set_destination";
const STATUS_TOOL_ID = "database_transfer_status";
const DATABASE_TRANSFER_RUN_TOOL_ID = "database_transfer_run";
const TRANSFER_NO_INPUT_SCHEMA = { type: "object", additionalProperties: false, properties: {} } as const;
const EXPECTED_DATABASE = [
    {
      // WIRED (tool-registrations.ts) against `adapter.sqlite.ts`'s `DatabaseIntrospectionPort.getHealth()`
      // — connectivity + `__drizzle_migrations` readability + drift status, exactly what that
      // method computes. Deliberately does NOT report disk headroom or interrupted-migration state:
      // no adapter for either exists yet (disk headroom has no seam anywhere in this codebase;
      // interrupted-migration state lives on `migrationRunsRepo`/`siteStatusRepo`, a separate port
      // this tool does not read), so the description names only what the tool returns.
      name: "database_get_health",
      description: [
        "Check this site's database health.",
        "Use when: You want to check connectivity and whether the migration table can be read.",
        "Don't use when: You need schema snapshots or a list of unapplied changes. Use database_get_schema_state or database_list_pending_migrations.",
        "Arguments: No arguments.",
        "Returns: canOpenDb, migrationsTableReadable, and driftStatus, which can be unknown.",
        "Side effects: Reads database status.",
        "Fails when: ToolInputError for unexpected arguments and ForbiddenError without database.read.",
      ].join("\n"),
      inputSchema: NO_INPUT_SCHEMA,
    },
    {
      // WIRED (tool-registrations.ts) against `adapter.sqlite.ts`'s `DatabaseIntrospectionPort.getSchemaState()`,
      // which reads the two real `SchemaSnapshot`s (`.site-meta.json`, `__drizzle_migrations`) this
      // entry's own comment used to say no adapter supplied, and passes them through `drift.ts`'s
      // `getDriftStatus` unchanged.
      name: "database_get_schema_state",
      description: [
        "Check whether the stored and applied schema identities agree.",
        "Use when: You want to compare the saved schema stamp with the applied migration identity.",
        "Don't use when: You need a connectivity check or a list of unapplied migrations. Use database_get_health or database_list_pending_migrations.",
        "Arguments: No arguments.",
        "Returns: status (in-sync, ahead, behind, diverged, or unknown), siteMeta, and runtime. Each snapshot can be null.",
        "Side effects: Reads schema identities.",
        "Fails when: ToolInputError for unexpected arguments and ForbiddenError without database.read.",
      ].join("\n"),
      inputSchema: NO_INPUT_SCHEMA,
    },
    {
      // WIRED (tool-registrations.ts) against `adapter.sqlite.ts`'s `DatabaseIntrospectionPort.listPendingMigrations()`
      // — diffs the bundled `db/drizzle/meta/_journal.json` against `__drizzle_migrations`'s
      // applied rows. Note this is the Drizzle-migration-file sense of "pending", distinct from
      // `migration_runs`'s own in-flight-migration-run tracking (`boot/reconcile-interrupted-migration.ts`).
      name: "database_list_pending_migrations",
      description: [
        "List bundled database migrations that have yet to be applied.",
        "Use when: You want to see which migration entries are outstanding.",
        "Don't use when: You need to check for an interrupted operation. Use recovery_get_status.",
        "Arguments: No arguments.",
        "Returns: items with the index and tag of each pending migration.",
        "Side effects: Reads the migration journal and applied migration records.",
        "Fails when: ToolInputError for unexpected arguments and ForbiddenError without database.read.",
      ].join("\n"),
      inputSchema: NO_INPUT_SCHEMA,
    },
    {
      name: "database_query_timeline",
      description: [
        "Read a page of the database operations timeline.",
        "Use when: You want the history of migrations, backups, or restores.",
        "Don't use when: You need a list of currently available backups. Use database_list_restore_points.",
        "Arguments: All optional: kind, outcome, fromDate and toDate for inclusive ISO-8601 bounds, cursor from nextCursor, and limit (default 50, maximum 200).",
        "Returns: items with id, kind, createdAt, restorePointId, and outcome, newest first, plus nextCursor (null on the final page).",
        "Side effects: Reads the database ledger.",
        "Fails when: ToolInputError for malformed input or an invalid limit and ForbiddenError without database.read.",
      ].join("\n"),
      inputSchema: TIMELINE_QUERY_SCHEMA,
    },
    {
      name: "database_list_restore_points",
      description: [
        "List the recorded database restore points.",
        "Use when: You need a checkpoint ID or want to see when checkpoints were captured.",
        "Don't use when: You want to see migration and restore events. Use database_query_timeline. To create a checkpoint, use backup_create_restore_point.",
        "Arguments: No arguments.",
        "Returns: items with id, trigger, costClass, kind, watermarkAtCapture, createdAt, and artifactRef, newest first.",
        "Side effects: Reads restore-point records.",
        "Fails when: ToolInputError for unexpected arguments and ForbiddenError without database.read.",
      ].join("\n"),
      inputSchema: NO_INPUT_SCHEMA,
    },
    {
      // database_plan_migrate_forward is a read (ADR-041 §6): it recomputes and returns a plan,
      // never mutates durable state. Verified directly against `core/gated-mutations/gateway.ts`'s
      // `plan()`, which persists nothing — it authorizes, calls `hooks.computePlan()`, and returns
      // the result. Safe to wire despite migrate-forward's overall high-risk classification: the
      // step that actually redeems a plan into a mutation (`confirm()`) can never be reached by an
      // agent principal at all (the gateway's own actor-class rule reserves `confirm()` for a
      // human/api_key caller — AC-12), and no tool in this catalog exposes `confirm()`.
      name: "database_plan_migrate_forward",
      description: [
        "Preview the forward-migration plan and its restore-point cost class.",
        "Use when: You want to see whether the site can take a restore point for the migration workflow.",
        "Don't use when: You want a list of unapplied changes or to start the approval flow. Use database_list_pending_migrations or database_execute_migrate_forward.",
        "Arguments: No arguments.",
        "Returns: domain, planId, planHash, and details with costClass and siteId.",
        "Side effects: Computes a plan and may record issuance for approval. The database migration workflow does not run.",
        "Fails when: ToolInputError for unexpected arguments. The gateway throws ForbiddenError when authorization fails, including OWNER_REQUIRED if a configured approval store cannot issue a plan without an owner.",
      ].join("\n"),
      inputSchema: NO_INPUT_SCHEMA,
    },
    {
      // Asks the human in chat first (2026-09-24): wired with `humanConfirmedToolHandler`, which
      // shows a confirm dialog and, only on the human's own click, confirms as that human and
      // executes as the agent acting for them. A migrate-forward affects every domain at once, so
      // it stays gated; the model never sees or supplies a token.
      name: "database_execute_migrate_forward",
      description: [
        "Run the confirmed database forward-migration workflow.",
        "Use when: The user asks to proceed after seeing the restore-point cost class from database_plan_migrate_forward.",
        "Don't use when: You only want a preview or a standalone backup. Use database_plan_migrate_forward or backup_create_restore_point.",
        "Arguments: No arguments. A person must confirm in chat.",
        "Returns: migrated: true on success, or the confirmation outcome if the person does not approve in time.",
        "Side effects: After confirmation, captures a restore point and records the migration in the ledger. The built-in migration hook leaves schema application to startup.",
        "Fails when: ToolInputError with DATABASE_RESTORE_POINT_UNAVAILABLE if backup is unavailable. ForbiddenError if authorization fails, PlanStaleError for a stale plan, TokenExpiredError or TokenAlreadyRedeemedError for an unusable token, and MigrationAlreadyInFlightError when a migration or restore holds the operation lock.",
      ].join("\n"),
      inputSchema: NO_INPUT_SCHEMA,
    },
    {
      // Canonical wiring lives in `buildDatabaseRegistrations` (tool-registrations.ts) — ADR-041 §6
      // names this as "the named tool for the `backup.create` permission" on the Storage/Database
      // domain. `features/recovery/agent-tools.ts` also declares an entry of this same name (a
      // pre-existing cross-domain id collision this dispatch found, not introduced by it); that
      // entry is deliberately left unwired in Recovery's own build function — see its file header.
      name: "backup_create_restore_point",
      description: [
        "Capture a manual database restore point.",
        "Use when: The user wants a fresh checkpoint outside the migration workflow.",
        "Don't use when: You want to find a checkpoint or check how captures work. Use database_list_restore_points or backup_get_capabilities.",
        "Arguments: Optional costAck. Set it to true after the user acknowledges the cost when the cost class is expensive.",
        "Returns: restorePoint with id, costClass, and kind.",
        "Side effects: Captures a backup artifact and saves a restore-point record with trigger manual.",
        "Fails when: ToolInputError for malformed arguments, ForbiddenError without backup.create, ValidationError for unacknowledged expensive captures, or RestorePointUnavailableError if no capture mechanism is available.",
      ].join("\n"),
      inputSchema: CREATE_RESTORE_POINT_SCHEMA,
    },
    {
      // NOT WIRED (tool-registrations.ts): the rollback hand-off — an agent never gets a restore
      // lever from this domain, only a deep-link routing envelope pointing at the Recovery surface
      // (ADR-041 §6). No envelope-MINTING function exists in this codebase yet (only the receiving
      // side, `recovery/deep-link.ts`'s `resolveDeepLinkContext`, does) and minting one honestly
      // needs a real schema-drift computation this dispatch has no adapter for — see
      // `database_get_schema_state`'s own note. Fabricating a placeholder `drift` value would
      // violate this codebase's own "never fabricate" discipline (`disclosure.ts`'s identical rule).
      name: "database_get_restore_guidance",
      description:
        "Returns a deep-link routing envelope pointing at the Recovery surface for restoring this site to an earlier snapshot. Never itself a restore lever.",
    },
  ];
const EXPECTED_TRANSFER = [
  {
    name: PLAN_TOOL_ID,
    description: [
      "Plans a COPY of this site's data into a Postgres database while this site keeps running on its built-in storage. The usual schema names are 'tovu' for the first site copied there, 'tovu_<site name>' for any other. The plan uses the schema already marked as belonging to this site or finds an available name, adding a suffix when needed.",
      "Use when: The user asks to copy, move, or transfer their data to Postgres, or before calling database_transfer_run so you can report what will be copied and obtain a planId.",
      "Don't use when: No destination is saved yet or the user wants to change the Postgres address (use database_transfer_set_destination instead), you only want to check where copies go or how the last copy went (use database_transfer_status instead), or you already have a valid planId ready to execute (use database_transfer_run instead).",
      "Arguments: Takes no arguments (empty object {}). Uses the destination saved via database_transfer_set_destination.",
      "Returns: { planned: true, planId, expiresAt, destination: { host, port, database, user }, area, snapshotAt, tableCount, rowCount, replaces, leftOut, notes, nextStep } (planId is single-use and valid for 10 minutes; pass it to database_transfer_run), or { planned: false, code, message, nextStep? }.",
      "Side effects: None on durable state; read-only (captures and unlinks a temporary snapshot, inspects the Postgres target, and stores an in-memory 10-minute plan). Logins, saved keys, secret settings, and files/photos are never copied.",
      "Fails when: ToolInputError for unexpected arguments, ForbiddenError without database-transfer.run permission, or DestinationUnreadableError if the sealed destination cannot be opened. The tool returns { planned: false, code, message } with code NO_DESTINATION, UNREACHABLE, SERVER_TOO_OLD, TARGET_NOT_OURS, NO_CREATE_PERMISSION, UNAVAILABLE, DATABASE_SNAPSHOT_FAILED, or SCHEMA_MISMATCH.",
      "Keywords: plan database copy, transfer to postgres, preview migration. Example requests: \"plan copying my data to Postgres\", \"show me what would be copied to my database\"",
    ].join("\n"),
    inputSchema: TRANSFER_NO_INPUT_SCHEMA,
  },
  {
    name: SET_DESTINATION_TOOL_ID,
    description: [
      "Opens a human-gated private form where the user pastes a Postgres database address, verifies connectivity and permissions, and saves it as this site's single copy destination.",
      "Use when: No Postgres destination is saved yet (such as after database_transfer_plan returns NO_DESTINATION) or the user wants to set or replace the destination database address.",
      "Don't use when: A destination is already saved and you want to plan a copy (use database_transfer_plan instead), inspect status (use database_transfer_status instead), or execute a planned copy (use database_transfer_run instead). You must never ask for it in chat. If the user shares it there, do not repeat it. Open this tool and suggest changing that database password.",
      "Arguments: Takes no arguments (empty object {}). The connection string is collected only via the private form and is never passed as input or returned.",
      "Returns: { saved: true, destination: { host, port, database, user }, replaces } (replaces is the earlier copy timestamp or null), { saved: false, code, message }, or { saved: false, reason } (\"cancelled\", \"expired\", or \"abandoned\"). Next call database_transfer_plan.",
      "Side effects: Displays a private interactive form and waits; on valid submission, persists the destination connection string in durable storage (replacing any previous destination for this site). Does not copy data.",
      "Fails when: ForbiddenError without database-transfer.run permission or ToolInputError for unexpected arguments or a missing interactive form channel. The tool returns { saved: false, code, message } with INVALID_CONNECTION_STRING, UNREACHABLE, SERVER_TOO_OLD, TARGET_NOT_OURS, or NO_CREATE_PERMISSION, or { saved: false, reason } (\"cancelled\", \"expired\", \"abandoned\").",
      "Keywords: set postgres destination, database connection string, configure transfer target. Example requests: \"connect my Postgres database for copies\", \"change where my database copy goes\"",
    ].join("\n"),
    inputSchema: TRANSFER_NO_INPUT_SCHEMA,
  },
  {
    name: STATUS_TOOL_ID,
    description: [
      "Reports the saved Postgres copy destination (host, port, database, user only), the last recorded copy outcome for that destination, and the copy marker currently stored on that destination.",
      "Use when: The user asks whether their data is copied, where copies go, or when and how the last database copy finished.",
      "Don't use when: You want to set or change the destination (use database_transfer_set_destination instead), preview a new copy and obtain a planId (use database_transfer_plan instead), or run a copy (use database_transfer_run instead).",
      "Arguments: Takes no arguments (empty object {}).",
      "Returns: { destination: { host, port, database, user } | null, lastRun: { copied: true, snapshotAt, tableCount, rowCount } | { copied: false, snapshotAt, code, message } | null, copyOnDestination: { site, snapshotAt } | null | { unreachable: string } }.",
      "Side effects: None; read-only (connects to the saved destination only to read its marker when configured). Never exposes the connection string.",
      "Fails when: ToolInputError for unexpected arguments, ForbiddenError without database-transfer.run permission, or DestinationUnreadableError if the sealed destination cannot be opened. If the destination cannot be reached, returns { unreachable: message } in copyOnDestination instead of throwing.",
      "Keywords: database transfer status, last postgres copy, backup target status. Example requests: \"is my data copied to Postgres?\", \"when was the last database copy?\"",
    ].join("\n"),
    inputSchema: TRANSFER_NO_INPUT_SCHEMA,
  },
  {
    name: DATABASE_TRANSFER_RUN_TOOL_ID,
    description: [
      "Writes the snapshot prepared by database_transfer_plan into this site's private Postgres schema in a single transaction and verifies every table's row count.",
      "Use when: You have a valid planId from database_transfer_plan, have explained to the user what will be copied, and are ready to execute the copy.",
      "Don't use when: You do not have a valid planId yet (use database_transfer_plan first), need to set or change the destination (use database_transfer_set_destination instead), or only want to inspect status (use database_transfer_status instead).",
      "Arguments: planId (required single-use string returned by database_transfer_plan; valid for 10 minutes and bound to the calling principal and workspace).",
      "Returns: { copied: true, destination, area, snapshotAt, tableCount, rowCount, tables: [{ name, rows }], unvalidatedConstraints?, note? }, { copied: false, cancelled: true } on decline, { copied: false, cancelled: false, reason } if confirmation expired or was abandoned, or { copied: false, cancelled: false, code, message }.",
      "Side effects: Writes the planned snapshot in one Postgres transaction into this site's private schema and records the run outcome; a first copy runs immediately, while replacing an earlier copy permanently deletes it, so it first shows a human Copy/Cancel confirmation card and replaces only this site's schema (failures roll back and keep any earlier copy).",
      "Fails when: planId is missing or invalid (ToolInputError), the caller lacks database-transfer.run permission (ForbiddenError), a replacement copy has no interactive confirmation channel (ToolInputError when emitSurface is absent), or returns { copied: false, cancelled: false, code, message } with code PLAN_NOT_FOUND, PLAN_EXPIRED, TARGET_NOT_OURS, COPY_FAILED, or COUNT_MISMATCH.",
      "Keywords: run database copy, execute postgres transfer, push copy. Example requests: \"go ahead and copy my database to Postgres\", \"run the planned database transfer\"",
    ].join("\n"),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["planId"],
      properties: { planId: { type: "string", description: "The planId database_transfer_plan returned. Single-use; valid for 10 minutes." } },
    },
  },
];
const wire = (entry: { name: string; description: string; inputSchema?: unknown }) => ({ name: entry.name, description: entry.description, inputSchema: entry.inputSchema });
test("all thirteen descriptor names, descriptions and input schemas match the pinned literal", () => {
  const actual = [...getDatabaseAgentToolCatalog(), ...databaseTransferAgentToolCatalog].map(wire);
  assert.equal(actual.length, 13);
  assert.equal(JSON.stringify(actual), JSON.stringify([...EXPECTED_DATABASE, ...EXPECTED_TRANSFER].map(wire)));
});
