import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { getAgentDef } from "@jini-ai/agent-runtime";
import { assistantRunSettingFields, RUN_ENVIRONMENT_EXCLUSIONS } from "@tovu/contracts/assistant-run-settings";
import { requiresPersonalMcp } from "@tovu/contracts/assistant-run-personal-mcp";
import type { AssistantHostRequired, TurnInput, TurnPlan } from "@jini-ai/daemon/host";
import type { readLoginShellEnvironment } from "@jini-ai/platform/child-environment";
import { desktopLoginShellOptions } from "../../website/src/server/inbound/assistant/desktop-login-shell.ts";
import {
  assistantCliPermissions, isHostedAssistantRuntime, resolveAssistantCliPermissions,
  resolveAssistantDisallowedTools, resolveFullCliAccess, TOOLS_FIRST_RULE,
} from "@tovu/contracts/assistant-native-fallbacks";
import { ASSISTANT_HOUSE_RULES } from "@tovu/contracts/assistant-content-guidance";
import type { AssistantCliPermissions } from "@tovu/contracts/assistant-subagents-policy";
import type { HostSignals } from "@tovu/contracts/host-signals";
import type { TurnAddressee } from "./desktop-agent-tools.ts";

type Pad = Record<string, never>;
type HostEnv = Readonly<Record<string, string | undefined>>;
export type DesktopTurnScope = { addressee: TurnAddressee | null; resumeSessionId?: string };
type TurnPolicy = AssistantHostRequired<DesktopTurnScope, HostSignals, unknown>["turn"];
type PreparedAccess = { signals: HostSignals; access: Awaited<ReturnType<typeof resolveDesktopTurnAccess>> };
type DesktopTurnPolicy = TurnPolicy & {
  prepareScope(required: { scope: DesktopTurnScope; agentId: string; workDir: string }, optional?: Pad): Promise<{ scope: DesktopTurnScope; cwd: string }>;
};
type TurnReaders = {
  readFullCliAccess?: (required: { addressee: TurnAddressee | null }, optional?: Pad) => Promise<boolean | AssistantCliPermissions>;
  readLoginShellEnvironment: typeof readLoginShellEnvironment;
  getDef?: typeof getAgentDef;
  fileExists?: (path: string) => boolean;
};

const DESKTOP_SYSTEM_OVERLAY = [
  ASSISTANT_HOUSE_RULES.trimEnd(),
  "You are the Tovu desktop assistant: one assistant for the operator's whole Tovu desktop app and every website in it.",
  "Your tools are available through MCP: find them with search_tools, read one with describe_tool, run one with execute_delegated_tool.",
  "desktop.* tools act on the desktop app itself (list websites, add an existing one, reveal a folder, switch screens).",
  "site.list_tools and site.call_tool act on the website that was on screen when the current message was sent — and only that one.",
  TOOLS_FIRST_RULE,
].join("\n");
const RESTRICTED_OVERLAY = DESKTOP_SYSTEM_OVERLAY.replace(
  TOOLS_FIRST_RULE, "Native shell/file tools, agents and workflows are unavailable for this chat. Use the registered catalog tools.",
);

function desktopContext({ addressee }: { addressee: TurnAddressee | null }, _optional: Pad = {}): string {
  return addressee === null
    ? "[Desktop context] No website is on screen. Only desktop.* tools apply this turn."
    : `[Desktop context] On screen: the website "${addressee.name}" (${addressee.siteDir}). site.list_tools / site.call_tool reach it this turn.`;
}

function turnPrompt({ prompt, addressee }: { prompt: string; addressee: TurnAddressee | null }, _optional: Pad = {}): string {
  return `${desktopContext({ addressee })}\n\n${prompt}`;
}

function turnOverlay(
  { addressee, nativeToolAccess, resuming }: { addressee: TurnAddressee | null; nativeToolAccess: boolean; resuming: boolean },
  _optional: Pad = {},
): string {
  const overlay = nativeToolAccess ? DESKTOP_SYSTEM_OVERLAY : RESTRICTED_OVERLAY;
  // Keep live site context in the instructions without replaying it as part of the newest user message.
  return resuming ? `${overlay}\n${desktopContext({ addressee })}` : overlay;
}

function cliSettings(setting: boolean | AssistantCliPermissions | undefined) {
  return typeof setting === "object" ? setting : assistantCliPermissions({ enabled: setting ?? true });
}

/** Re-read owner policy for the selected provider before resolving its login environment. */
export async function resolveDesktopTurnAccess(
  { agentId, addressee, hostEnv, hostSignals, readFullCliAccess, readLoginShellEnvironment, getDef = getAgentDef }: TurnReaders & {
    agentId: string; addressee: TurnAddressee | null; hostEnv: HostEnv; hostSignals: HostSignals;
  },
  _optional: Pad = {},
): Promise<{
  nativeCapabilities: AssistantCliPermissions["capabilities"];
  nativeToolAccess: boolean;
  parityEnv: Record<string, string> | undefined;
}> {
  const owner = { isOwner: true, env: hostEnv };
  let setting: boolean | AssistantCliPermissions | undefined = false;
  if (resolveFullCliAccess(owner, { hostSignals })) setting = await readFullCliAccess?.({ addressee }, {});
  const settings = cliSettings(setting);
  const { enabled, capabilities } = resolveAssistantCliPermissions({ ...owner, settings, agentId }, { hostSignals });
  const nativeToolAccess = Object.values(capabilities).some(Boolean);
  const def = getDef({ id: agentId });
  const nativeCapabilities = { ...capabilities, userMcp: enabled && !!def && requiresPersonalMcp({ def }) };
  let parityEnv: Record<string, string> | undefined;
  if (nativeCapabilities.loginEnvironment) {
    parityEnv = await readLoginShellEnvironment({
      baseEnv: hostEnv, ...RUN_ENVIRONMENT_EXCLUSIONS,
    }, desktopLoginShellOptions({ platform: process.platform, desktop: true }));
  }
  return { nativeCapabilities, nativeToolAccess, parityEnv };
}

/** Native access works in the on-screen site; otherwise the run stays in the host work dir. */
function turnLocation(
  { scope, workDir, nativeToolAccess }: { scope: TurnAddressee | null; workDir: string; nativeToolAccess: boolean },
  _optional: Pad = {},
): { cwd: string; auditLocation: string } {
  const siteDir = scope?.siteDir;
  return { cwd: nativeToolAccess ? siteDir ?? workDir : workDir, auditLocation: siteDir ?? "desktop" };
}

function planTurn(
  { input, scope, signals, workDir, hostEnv, access, fileExists }: {
    input: TurnInput; scope: DesktopTurnScope | null; signals: HostSignals; workDir: string; hostEnv: HostEnv;
    access: Awaited<ReturnType<typeof resolveDesktopTurnAccess>>; fileExists: (path: string) => boolean;
  },
  _optional: Pad = {},
): TurnPlan {
  const { nativeCapabilities, nativeToolAccess, parityEnv } = access;
  const { addressee, resumeSessionId } = scope ?? { addressee: null };
  return {
    prompt: resumeSessionId === undefined ? turnPrompt({ prompt: input.prompt, addressee }) : input.prompt,
    ...turnLocation({ scope: addressee, workDir, nativeToolAccess }),
    allowPersonalMcpSetup: nativeCapabilities.userMcp,
    runOptions: {
      permissionMode: isHostedAssistantRuntime({ env: hostEnv }, { hostSignals: signals }) ? "restricted" : "bypass",
      nativeToolAccess, nativeCapabilities, cliParity: nativeToolAccess,
      ...(resumeSessionId === undefined ? {} : { resumeSessionId }),
      ...(parityEnv === undefined ? {} : { env: parityEnv }),
      disallowedTools: resolveAssistantDisallowedTools({ nativeToolAccess }, {}),
      ...assistantRunSettingFields({ userSettings: nativeCapabilities.userSettings, homeDir: hostEnv.HOME ?? hostEnv.USERPROFILE ?? homedir(), fileExists }),
      systemPromptOverlay: turnOverlay({ addressee, nativeToolAccess, resuming: resumeSessionId !== undefined }),
    },
  };
}

/** Bind the product's prompts, host facts and permissions to the generic per-turn contract. */
export function bindDesktopTurnPolicy(
  { hostEnv, resolveSignals, fileExists = existsSync, ...readers }: TurnReaders & { hostEnv: HostEnv; resolveSignals: (required: { env: HostEnv }, optional?: Pad) => HostSignals },
  _optional: Pad = {},
): DesktopTurnPolicy {
  // Key the resume lookup and the CLI launch on the same access decision, even if owner settings
  // change during startup. A scope is unique to a desktop turn, not a process-wide policy cache.
  const prepared = new WeakMap<DesktopTurnScope, PreparedAccess>();
  const readAccess = ({ agentId, scope, signals }: { agentId: string; scope: DesktopTurnScope | null; signals: HostSignals }, _optional: Pad = {}) =>
    resolveDesktopTurnAccess({ ...readers, agentId, addressee: scope?.addressee ?? null, hostEnv, hostSignals: signals });
  return {
    prepareScope: async ({ scope, agentId, workDir }, _optional = {}) => {
      const signals = resolveSignals({ env: hostEnv });
      const access = await readAccess({ agentId, scope, signals });
      prepared.set(scope, { signals, access });
      return { scope, cwd: turnLocation({ scope: scope.addressee, workDir, nativeToolAccess: access.nativeToolAccess }).cwd };
    },
    snapshotScope: ({ scope }, _optional = {}) => {
      if (scope === null) return null;
      const snapshot = { ...scope, addressee: scope.addressee && { ...scope.addressee } };
      const resolved = prepared.get(scope);
      if (resolved) prepared.set(snapshot, resolved);
      return snapshot;
    },
    readSignals: ({ scope }, _optional = {}) => (scope && prepared.get(scope)?.signals) || resolveSignals({ env: hostEnv }),
    plan: async ({ input, scope, signals, workDir }, _optional = {}) => {
      const access = (scope ? prepared.get(scope)?.access : undefined) ?? await readAccess({ agentId: input.agentId, scope, signals });
      const def = (readers.getDef ?? getAgentDef)({ id: input.agentId });
      if (def && !access.nativeCapabilities.userMcp && requiresPersonalMcp({ def })) {
        throw new Error(`${def.name} can't run with the current CLI access because it always loads its own MCP servers. Choose another installed agent.`);
      }
      return planTurn({ input, scope, signals, workDir, hostEnv, access, fileExists });
    },
  };
}
