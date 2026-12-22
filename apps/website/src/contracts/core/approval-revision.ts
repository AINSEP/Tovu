import { createHash } from "node:crypto";
import { isNonArrayRecord, type ApprovalPreconditionPort, type ToolExecutionContext } from "@jini-ai/core";

type RevisionRead = (required: { input: unknown; ctx: ToolExecutionContext }, optional?: Record<string, never>) => unknown;

/**
 * Binds an approval to a digest of the state the action will act on, for actions whose effect has
 * no transaction the approval can join. Jini captures the digest before the card and captures it
 * again just before the handler runs; a different digest refuses with CHANGED, so the person
 * reviews the new state instead of approving one thing and getting another. The handler keeps
 * its own effect-boundary checks. Only the digest is retained, never the state read.
 * @complexity One `read` per capture plus O(size of the state read) hashing.
 */
export function digestApprovalPrecondition(
  { resourceKey, targetOf, read }: {
    resourceKey: string;
    /** The one target the card names; a different target never reuses an approval. */
    targetOf: (required: { input: unknown }, optional?: Record<string, never>) => string;
    read: RevisionRead;
  },
  _optional: Record<string, never> = {},
): ApprovalPreconditionPort {
  return {
    capturePrecondition: async ({ input, ctx }) => ({
      resourceKey,
      targetId: targetOf({ input }),
      token: createHash("sha256").update(JSON.stringify(await read({ input, ctx }) ?? null)).digest("hex"),
    }),
    execute: ({ ctx, run }, options) => run(ctx, options),
  };
}

/** A tool's frozen input as a record (empty when it is not one). Readers name their target before
 *  the domain handler has validated the input, so a malformed input reads as "no field". */
export function approvalInputRecord({ input }: { input: unknown }, _optional: Record<string, never> = {}): Readonly<Record<string, unknown>> {
  const candidate = { value: input };
  return isNonArrayRecord(candidate) ? candidate.value : {};
}

/** A string field of a tool's frozen input, or `fallback` when the input lacks it. */
export function approvalInputString({ input, key }: { input: unknown; key: string }, { fallback = "" }: { fallback?: string } = {}): string {
  const value = approvalInputRecord({ input })[key];
  return typeof value === "string" ? value : fallback;
}
