import { ToolInputError, type ToolRegistration } from "@jini-ai/core";
import { mailboxTools, openMailbox } from "@jini-ai/mcp";
import type { LiveByokToolRun } from "./assistant-byok-turn.js";

// Provider turns run outside the daemon. Open a tool mailbox only on first use and never
// claim the conversation address that the daemon holds between CLI turns.
export function byokMailboxTools({ liveToolRuns, ownerPrincipalId }: {
  liveToolRuns: ReadonlyMap<string, LiveByokToolRun>; ownerPrincipalId: Promise<string>;
}, { directory }: { directory?: string } = {}): ToolRegistration[] {
  async function bound({ run, principal }: Pick<Parameters<ToolRegistration["handler"]>[0], "run" | "principal">) {
    if (principal.id !== await ownerPrincipalId) return;
    const turn = liveToolRuns.get(run.id);
    return turn?.principalId === principal.id && !turn.abort.signal.aborted ? turn : undefined;
  }

  return mailboxTools.map(({ name, description, inputSchema }): ToolRegistration => ({
    descriptor: { id: name, description, inputSchema, readOnly: name === "list_peers",
      sideEffects: name === "list_peers" ? "none" : "mutates-durable-state",
      metadata: { approval: { class: "edit", confirmation: "direct" } } },
    policy: { authorize: async ctx => await bound(ctx) ? "allow" : "deny" },
    handler: async ctx => {
      const turn = await bound(ctx);
      if (!turn || ctx.signal.aborted) throw new ToolInputError({ message: "This mailbox needs a live owner chat. Reopen it and retry." });
      turn.mailbox ??= openMailbox({ name: "byok-" + turn.runId, directory });
      return turn.mailbox.call({ tool: name, input: ctx.input ?? {} });
    },
  }));
}
