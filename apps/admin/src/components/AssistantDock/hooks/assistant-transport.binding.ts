import { getAssistantDockOpen, subscribeToAssistantDock } from "@jini-ai/admin/shell/lib/assistant-dock-bus";
import { useLayoutEffect, useState } from "react";
import { claimStartupNotice } from "@/lib/admin-failure-channel";
import { useAssistantTransport, useLocalCliDaemonPrewarm, type AssistantTransportInput, type AssistantTransportOptions } from "@jini-ai/admin/shell/components/AssistantDock/hooks/assistant-transport.hooks";

import { activateAssistantDaemon } from "@/lib/assistant-daemon-activation";
import { createTovuAssistantTransport, type CreateTovuAssistantTransportOptions } from "@/lib/assistant-transport";
import { withRunAlerts } from "@/lib/assistant-run-alerts";
import { isAgUiTransportEnabled } from "@/lib/assistant-transport-ag-ui";
import { selectedLocalCliReasoning } from "@jini-ai/admin/shell/lib/execution-settings-ledger";
import { localCliSelectionFromConfig } from "../execution-config-write";
import { getResumeCapableAgentIds } from "./agents-inventory.hooks";

/** The host collaborators the shell's `useAssistantTransport` requires: Tovu's transport factory, its two
 *  flag reads (the AG-UI canary and the resume-capable agent set) and the saved Local CLI selection readers. */
const tovuAssistantTransportOptions: AssistantTransportOptions = {
  // Turn 1's run has no conversation id of its own to send — the pane adopts one lazily, from
  // a message delta that does not exist yet when `runContext` is frozen. See
  // `CreateTovuAssistantTransportOptions.ensureConversationId` for the full mechanism and the
  // amnesia it caused.
  // The dock is where the Notifications settings take effect.
  createTransport: (options: CreateTovuAssistantTransportOptions) => withRunAlerts({ transport: createTovuAssistantTransport(options) }),
  activate: activateForSend,
  getAgUiEnabled: isAgUiTransportEnabled,
  // Which Local CLI agentIds carry their own multi-turn memory — see this file's own
  // `getResumeCapableAgentIds` doc, and `assistant-transport.ts`'s
  // `CreateTovuAssistantTransportOptions.getResumeCapableAgentIds` for the full contract.
  // `useRuntimeAccess`'s `listAgents`/`rescanAgents` keep the set it reads current.
  // (Here "this file" is `agents-inventory.hooks.ts`, where `getResumeCapableAgentIds` is bound to
  // this admin's own set; the hook that passes both to the factory lives in `@jini-ai/admin`'s
  // `assistant-transport.hooks`.)
  getResumeCapableAgentIds,
  selectedLocalCliReasoning: (config) => selectedLocalCliReasoning({ config }, {}),
  localCliSelectionFromConfig,
};

/** `useAssistantTransport` bound to Tovu's collaborators; `options` overrides individual ones (tests inject a fake factory). */
export function useTovuAssistantTransport(input: AssistantTransportInput, options: Partial<AssistantTransportOptions> = {}) {
  return useAssistantTransport(input, { ...tovuAssistantTransportOptions, ...options });
}

// The package preserves diagnostics for callers. Only the dock turns a known failure into copy.
function startupNotice(text: string | null) {
  const details = text?.match(/\nDetails: HTTP 503; AGENT_DAEMON_KNOWN_FAILED\b([^\n]*)/);
  if (!details || !text) return null;
  const id = details[1]?.match(/\bERR-[A-Z0-9-]+\b/)?.[0];
  if (text.startsWith("The assistant could not start because another program"))
    return { id, message: "Another program is using the assistant’s connection, so close any other copy of Tovu." };
  if (text.startsWith("The assistant keeps stopping"))
    return { id, message: "The assistant keeps stopping during startup, so report this problem to support." };
  return { id, message: "The assistant could not start, so report this problem to support." };
}

const sendFailures = new Set<(incident: string) => void>();

async function activateForSend(input: Parameters<typeof activateAssistantDaemon>[0]) {
  try {
    await activateAssistantDaemon(input);
  } catch (cause) {
    const notice = startupNotice(cause instanceof Error ? cause.message : null);
    if (!notice) throw cause;
    for (const notify of sendFailures) notify(notice.id ?? notice.message);
    throw new Error(notice.message, { cause });
  }
}

/** The shared wake hook gets its activation policy from the host, just like first send. */
export function useTovuLocalCliDaemonPrewarm(requiredArgs: Omit<Parameters<typeof useLocalCliDaemonPrewarm>[0], "activate">, optionalArgs: { activate?: typeof activateAssistantDaemon } = {}): string | null {
  const error = useLocalCliDaemonPrewarm({ ...requiredArgs, activate: optionalArgs.activate ?? activateAssistantDaemon });
  const notice = startupNotice(error);
  const id = notice?.id;
  const [sent, setSent] = useState<string>();
  useLayoutEffect(() => {
    const unsubscribe = subscribeToAssistantDock(() => { if (!getAssistantDockOpen()) setSent(undefined); });
    sendFailures.add(setSent);
    return () => { unsubscribe(); sendFailures.delete(setSent); };
  }, []);
  useLayoutEffect(() => id ? claimStartupNotice(id) : undefined, [id]);
  // Once the failed turn owns the message, remove the prewarm banner for that incident.
  if (!notice) return error;
  return sent === (id ?? notice.message) ? null : notice.message;
}
