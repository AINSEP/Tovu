/**
 * @file Public surface of the local admin Trash feature (phase 1 — Posts, Comments, Media,
 * Redirects). Design of record: `ADS-memory/reports/2026-09-20-trash-delete-architecture.md`.
 *
 * Domains deliberately do NOT import from here. They receive a pre-bound `RemoveEntity` through
 * their own dependency object, so nothing in `post.ts`, `redirects.ts`, the comments write-service
 * or the media route knows a Trash exists.
 */
import { createDirectoryRollbackReporter } from "@jini-ai/cms/trash/site/directory-rollback-log";
import { processIncidentReporter } from "#src/platform/observability/process-incident-reporter";
export { TRASH_TABLES } from "./repo.sqlite.js";

export type { TrashDb } from "./db-port.js";

export { filterVisibleTrashItems, mayActOnEntityType, TRASH_READ_PERMISSION } from "./permissions.js";

export { createContentDbTransactionRunner, SqliteTrashRepo } from "./repo.sqlite.js";

export { attributeAssistantTrash } from "./assistant-actor.js";

export { createCommentTrashAdapter, COMMENT_ENTITY_TYPE } from "./adapters/comment.js";
/** The one host binding of the Jini rollback reporter: a failed unhide is written to stderr as one line
 *  ending in its incident reference; the shared incident record keeps the redacted error itself. Every
 *  composition mount and theme trash wiring imports it from here (theme files are frozen). */
export const reportDirectoryRollbackFailure = createDirectoryRollbackReporter({ log: ({ message }) => console.error(message) }, { reporter: processIncidentReporter });
