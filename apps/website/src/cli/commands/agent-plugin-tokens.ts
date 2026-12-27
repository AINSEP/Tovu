import type { TokenCheckOutcome } from "@jini-ai/agent-plugins/connect";

import { readStreamText } from "@jini-ai/cli";
import { redactedFailureText } from "../../platform/failure-text.js";
import { bundledAgentPluginsDir } from "../../platform/site-dir/product-root.js";
import { composePluginCredentials } from "../../server/runtime/composition/agent-plugin-service-ports.js";
import { ValidationError } from "../../platform/site-dir/index.js";
import { createDefaultHttpClient } from "../../platform/http/client.js";
import { CUSTOM_CREDENTIALS_EGRESS_POLICY } from "../../platform/http/egress-policies.js";
import {
  firstNewSiteAgentPluginTokenRefusal,
  listNewSiteAgentPluginTokenSignInPlugins,
  parseNewSiteAgentPluginTokens,
  resolveBundledAgentPlugin,
} from "../../features/agent-plugins/new-site-agent-plugin-tokens.js";
import { checkAgentPluginAccessToken } from "../../features/agent-plugins/token-sign-in.js";
import { sealPendingAgentPluginTokensForNewSite } from "../../server/runtime/composition/pending-agent-plugin-tokens.js";

/**
 * @file The CLI side of "connect services while creating a site" (2026-09-29): `tovu init
 * --agent-plugin-tokens-stdin` and `tovu agent-plugins token-sign-in --json`. The desktop app's
 * "Create website" runs these (it shells out to the CLI instead of importing `apps/website`), so it
 * offers the same optional token fields, checked and stored by the same rules
 * (`features/agent-plugins/new-site-agent-plugin-tokens.ts`) as the admin's create route.
 *
 * Tokens arrive on stdin only, never argv (visible to every process) and never env. Nothing here
 * prints a token.
 */

/**
 * The `{ [pluginId]: token }` JSON object read from stdin, validated by the create route's rules.
 * @throws {ValidationError} Not JSON, or not that shape. The message never carries a token.
 */
export async function readNewSiteAgentPluginTokensFromStdin(_required: Record<string, never>, { read = () => readStreamText({ input: process.stdin }) }: { read?: () => Promise<string> } = {}): Promise<Record<string, string>> {
  let raw: unknown;
  try {
    raw = JSON.parse(await read());
  } catch {
    throw new ValidationError({ message: "init: --agent-plugin-tokens-stdin expects a JSON object on stdin" });
  }
  return validateNewSiteAgentPluginTokens({ raw });
}

/** Both stdin formats use the create route's validation before creating a site. */
export function validateNewSiteAgentPluginTokens({ raw }: { raw: unknown }, _optional: Record<string, never> = {}): Record<string, string> {
  const parsed = parseNewSiteAgentPluginTokens({ raw });
  if (!parsed.ok) throw new ValidationError({ message: `init: ${parsed.error}` });
  return parsed.tokens;
}

/** Checks one token against the bundled plugin's declared probe URL. */
export type NewSiteAgentPluginTokenCheck = (input: { pluginId: string; token: string }) => Promise<TokenCheckOutcome>;

/** The real check: the bundled plugins (the new site has no workspace yet) and the guarded client. */
export function defaultNewSiteAgentPluginTokenCheck(_required: Record<string, never>, { sourceRoot = bundledAgentPluginsDir({}) }: { sourceRoot?: string } = {}): NewSiteAgentPluginTokenCheck {
  const httpClient = createDefaultHttpClient({ policy: CUSTOM_CREDENTIALS_EGRESS_POLICY });
  const resolveInstalledPlugin = resolveBundledAgentPlugin({ bundledSourceRoot: sourceRoot });
  return (input) => checkAgentPluginAccessToken({ workspaceId: "new-site", credentials: composePluginCredentials({ httpClient }), resolveInstalledPlugin }, input);
}

/**
 * Refuses before anything is created when a token is rejected or its plugin takes no token.
 * @throws {ValidationError} The same plain message the admin's create route returns.
 */
export async function assertNewSiteAgentPluginTokensAccepted({ tokens, check }: { tokens: Readonly<Record<string, string>>; check: NewSiteAgentPluginTokenCheck }, _optional: Record<string, never> = {}): Promise<void> {
  const refusal = await firstNewSiteAgentPluginTokenRefusal({ check, tokens });
  if (refusal) throw new ValidationError({ message: refusal.error });
}

/** Seals the tokens into the just-created site, applied at its first boot. */
export type SealNewSiteAgentPluginTokens = (input: { siteDir: string; siteKeyId: string; tokens: Readonly<Record<string, string>> }) => Promise<void>;

/**
 * Seals the tokens and prints one `agent-plugin-tokens: saved|failed <ids>` stdout line (the desktop
 * app reads it). The site already exists, so a failure is reported, not thrown.
 */
export async function storeNewSiteAgentPluginTokens(
  { site, tokens }: { site: { dir: string; siteId: string }; tokens: Readonly<Record<string, string>> },
  { seal = sealPendingAgentPluginTokensForNewSite, write = (line) => void process.stdout.write(line), warn = (line) => void process.stderr.write(line) }: {
    seal?: SealNewSiteAgentPluginTokens; write?: (line: string) => void; warn?: (line: string) => void;
  } = {},
): Promise<void> {
  const pluginIds = Object.keys(tokens);
  if (pluginIds.length === 0) return;
  try {
    await seal({ siteDir: site.dir, siteKeyId: site.siteId, tokens });
    write(`agent-plugin-tokens: saved ${pluginIds.join(",")}\n`);
  } catch (error) {
    warn(`agent-plugin tokens were not saved: ${redactedFailureText({ error }, { exactSecrets: Object.values(tokens) })}\n`);
    write(`agent-plugin-tokens: failed ${pluginIds.join(",")}\n`);
  }
}

/**
 * `tovu agent-plugins token-sign-in --json`: the bundled plugins a new site can be connected to with
 * a pasted token, as `{ "plugins": [{ pluginId, displayName, helpUrl }] }`.
 */
export async function runTokenSignInPluginsCommand(
  _required: Record<string, never>,
  { sourceRoot = bundledAgentPluginsDir({}), output = ({ message }: { message: string }, _optional = {}) => { process.stdout.write(message); } }: { sourceRoot?: string; output?: (required: { message: string }, optional?: Record<string, never>) => void } = {},
): Promise<void> {
  const plugins = await listNewSiteAgentPluginTokenSignInPlugins({ bundledSourceRoot: sourceRoot });
  output({ message: `${JSON.stringify({ plugins })}\n` });
}
