import type { AssistantHostRequired, TurnInput, TurnPlan } from "@jini-ai/daemon/host";
import type { readLoginShellEnvironment } from "@jini-ai/platform/child-environment";
import {
  assistantCliPermissions, isHostedAssistantRuntime, resolveAssistantCliPermissions,
  resolveAssistantDisallowedTools, resolveFullCliAccess, TOOLS_FIRST_RULE,
} from "@tovu/contracts/assistant-native-fallbacks";
import type { AssistantCliPermissions } from "@tovu/contracts/assistant-subagents-policy";
import type { HostSignals } from "@tovu/contracts/host-signals";
import type { TurnAddressee } from "./desktop-agent-tools.ts";
import { loadDesktopHouseRules } from "./desktop-house-rules.ts";
import { prependAssistantHouseRules } from "../../website/src/platform/assistant-house-rules.ts";

type Pad = Record<string, never>;
type HostEnv = Readonly<Record<string, string | undefined>>;
type TurnPolicy = AssistantHostRequired<TurnAddressee, HostSignals, unknown>["turn"];
type TurnReaders = {
  readFullCliAccess?: (required: { addressee: TurnAddressee | null }, optional?: Pad) => Promise<boolean | AssistantCliPermissions>;
  readLoginShellEnvironment: typeof readLoginShellEnvironment;
};

const DESKTOP_SYSTEM_OVERLAY = [
  "You are the Tovu desktop assistant: one assistant for the operator's whole Tovu desktop app and every website in it.",
  "Your tools are Jini tools reached through the `jini` MCP server: find them with search_tools, read one with describe_tool, run one with execute_delegated_tool.",
  "desktop.* tools act on the desktop app itself (list websites, add an existing one, reveal a folder, switch screens).",
  "site.list_tools and site.call_tool act on the website that was on screen when the current message was sent — and only that one.",
  TOOLS_FIRST_RULE,
].join("\n");
const RESTRICTED_OVERLAY = DESKTOP_SYSTEM_OVERLAY.replace(
  TOOLS_FIRST_RULE, "Native shell/file tools, agents and workflows are unavailable for this chat. Use the registered catalog tools.",
);

function turnPrompt({ prompt, addressee }: { prompt: string; addressee: TurnAddressee | null }, _optional: Pad = {}): string {
  const scope = addressee === null
    ? "[Desktop context] No website is on screen. Only desktop.* tools apply this turn."
    : `[Desktop context] On screen: the website "${addressee.name}" (${addressee.siteDir}). site.list_tools / site.call_tool reach it this turn.`;
  return `${scope}\n\n${prompt}`;
}

/** Re-read owner policy for the selected provider before resolving its login environment. */
export async function resolveDesktopTurnAccess(
  { agentId, addressee, hostEnv, hostSignals, readFullCliAccess, readLoginShellEnvironment }: TurnReaders & {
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
  const settings = typeof setting === "object" ? setting : assistantCliPermissions({ enabled: setting ?? true });
  const { capabilities: nativeCapabilities } = resolveAssistantCliPermissions({ ...owner, settings, agentId }, { hostSignals });
  const nativeToolAccess = Object.values(nativeCapabilities).some(Boolean);
  let parityEnv: Record<string, string> | undefined;
  if (nativeCapabilities.loginEnvironment) {
    parityEnv = await readLoginShellEnvironment({
      baseEnv: hostEnv, excludedPrefixes: ["TOVU_", "JINI_"], excludedKeys: ["DATABASE_URL"], excludedSuffixes: ["_ROOT_KEY"],
    }, {});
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
  { input, scope, signals, workDir, hostEnv, access, houseRules }: {
    input: TurnInput; scope: TurnAddressee | null; signals: HostSignals; workDir: string; hostEnv: HostEnv;
    access: Awaited<ReturnType<typeof resolveDesktopTurnAccess>>; houseRules: string;
  },
  _optional: Pad = {},
): TurnPlan {
  const { nativeCapabilities, nativeToolAccess, parityEnv } = access;
  return {
    prompt: turnPrompt({ prompt: input.prompt, addressee: scope }),
    ...turnLocation({ scope, workDir, nativeToolAccess }),
    allowPersonalMcpSetup: nativeCapabilities.userMcp,
    runOptions: {
      // K3/K4 apply to native tools as well as site.call_tool; the runtime owns enforcement.
      filesystemRoot: turnLocation({ scope, workDir, nativeToolAccess }).cwd,
      permissionMode: isHostedAssistantRuntime({ env: hostEnv }, { hostSignals: signals }) ? "restricted" : "bypass",
      nativeToolAccess, nativeCapabilities, cliParity: nativeToolAccess,
      ...(parityEnv === undefined ? {} : { env: parityEnv }),
      disallowedTools: resolveAssistantDisallowedTools({ nativeToolAccess }, {}),
      systemPromptOverlay: prependAssistantHouseRules({ houseRules, prompt: nativeToolAccess ? DESKTOP_SYSTEM_OVERLAY : RESTRICTED_OVERLAY }),
    },
  };
}

/** Bind the product's prompts, host facts and permissions to the generic per-turn contract. */
export function bindDesktopTurnPolicy(
  { hostEnv, resolveSignals, ...readers }: TurnReaders & { hostEnv: HostEnv; resolveSignals: (required: { env: HostEnv }, optional?: Pad) => HostSignals },
  { loadHouseRules = loadDesktopHouseRules }: { loadHouseRules?: typeof loadDesktopHouseRules } = {},
): TurnPolicy {
  // owner decision 2026-11-30: read at host boot, then reuse across all turns and CLI selections.
  const houseRules = loadHouseRules({ env: hostEnv });
  return {
    snapshotScope: ({ scope }, _optional = {}) => scope === null ? null : { ...scope },
    readSignals: (_required, _optional = {}) => resolveSignals({ env: hostEnv }),
    plan: async ({ input, scope, signals, workDir }, _optional = {}) => {
      const access = await resolveDesktopTurnAccess({ ...readers, agentId: input.agentId, addressee: scope, hostEnv, hostSignals: signals });
      return planTurn({ input, scope, signals, workDir, hostEnv, access, houseRules });
    },
  };
}
