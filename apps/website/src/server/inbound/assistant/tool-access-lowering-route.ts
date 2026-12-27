import { respondToApiError } from "#src/server/error-mapping/respond";
import type { Express } from 'express';
import { z } from 'zod/v3';
import type { ToolAccessStopResult } from '@jini-ai/daemon';
import type { ToolAccessChange } from '@jini-ai/core/contracts/site/daemon';
import { sendAdminFailure } from '#src/server/inbound/shared/admin-failure';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';

export const TOOL_ACCESS_LOWERING_PATH = '/api/tool-access/lower';
const ids = z.array(z.string().min(1).max(128)).max(32).optional();
const changeSchema = z.object({ agentIds: ids, serverIds: ids, pluginIds: ids }).strict()
  .refine(value => [value.agentIds, value.serverIds, value.pluginIds].some(values => values && values.length > 0));

/** The full daemon bearer gate is mounted by the scope before this route; run credentials cannot
 * call this path. Input never selects a site or principal, only launch snapshots in this scope.
 * @complexity O(n) validated IDs, with a 1 KiB control payload cap and no polling.
 */
export function registerToolAccessLoweringRoute({ app, lower, reporter }: {
  app: Pick<Express, 'post'>;
  lower: (required: ToolAccessChange) => Promise<ToolAccessStopResult>;
  /** The scope's composed reporter. Required: the daemon scope app never runs `createApp`, so no `res.locals.failureReporter` exists here. */
  reporter: Pick<ErrorReporter, 'record'>;
}, _optional = {}): void {
  app.post(TOOL_ACCESS_LOWERING_PATH, async (req, res) => {
    const parsed = changeSchema.safeParse(req.body);
    if (!parsed.success || Buffer.byteLength(JSON.stringify(req.body)) > 1024) {
      respondToApiError({ res, code: "BAD_REQUEST", message: 'Tool access changes require agent, server, or plugin IDs in a control payload at most 1 KiB.' }); return;
    }
    try {
      const result = await lower(parsed.data);
      res.status(result.failedRunIds.length === 0 ? 200 : 503).json({ ok: result.failedRunIds.length === 0, ...result });
    } catch (error) {
      sendAdminFailure({ res, error, reporter }, { operation: "tool-access:lower", message: "Couldn't stop affected answers after tool access changed." });
    }
  });
}
