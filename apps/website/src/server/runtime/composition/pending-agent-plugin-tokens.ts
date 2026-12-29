import { orFallback, orFallbackSync } from "@jini-ai/core/errors/idioms";
import fs from "node:fs";
import path from "node:path";
import { createNodeAtomicFilesystem, writeJsonFileAtomic } from "@jini-ai/platform/fs";

import type { SecretSealerPort } from "@jini-ai/integrations/secrets";
import { ensureSiteKey } from "#src/server/runtime/composition/site-key-write-bindings";
import type { SealedSecret } from "@jini-ai/platform/secrets";

import { siteSecretSealer, type SiteSecretSealer } from "./storage-secret.js";

/**
 * @file Access tokens typed into create-site onboarding, held for the NEW site until it first boots.
 *
 * The admin that creates a site runs as a different site: it cannot write the new site's plugin rows,
 * whose store, workspace and plugins only exist once that site boots. So the route seals each token
 * with the new site's own key (the way `storage-secret.ts` seals a Postgres connection string) into
 * {@link PENDING_AGENT_PLUGIN_TOKENS_FILENAME}, and the new site's first boot opens it with its own
 * sealer, hands each token to `features/agent-plugins/import-access-token.ts`, and deletes the file.
 *
 * Generic: keyed by plugin id, never by vendor. Errors never carry a token or the sealer's message.
 */

export const PENDING_AGENT_PLUGIN_TOKENS_FILENAME = ".pending-agent-plugin-tokens.json";

interface PendingTokensFile {
  version: 1;
  tokens: Record<string, SealedSecret>;
}

/** Binds a ciphertext to its plugin id, so one plugin's token never opens as another's. */
function pendingTokenAad({ pluginId }: { pluginId: string }, _optional = {}): string {
  return `tovu:agent-plugin-pending-token:v1:${pluginId}`;
}

/**
 * Makes sure the new site's key exists (as `sealConnectionStringForNewSite` does), then seals every
 * token into the site folder (0600, temp file then rename).
 *
 * @throws {Error} The site key could not be made, or the write failed. The message names no token.
 * @complexity One seal per token, one small file write.
 */
export async function sealPendingAgentPluginTokensForNewSite(
  required: {
    siteDir: string;
    siteKeyId: string;
    tokens: Readonly<Record<string, string>>;
  },
  // Ports, real by default (same seam as `sealConnectionStringForNewSite`): unit tests drive the
  // refusal and sealing arms in-process without minting a key under the real home directory.
  {
    ensure = ensureSiteKey,
    sealerFor = (siteKeyIdForSite: string) => siteSecretSealer({ siteDir: required.siteDir }, { env: process.env, siteKeyId: siteKeyIdForSite }),
  }: { ensure?: typeof ensureSiteKey; sealerFor?: (siteKeyId: string) => SiteSecretSealer } = {},
): Promise<void> {
  const { siteDir, siteKeyId, tokens } = required;
  // A site being created holds no key-dependent data yet.
  const ensured = await ensure({ siteDir, siteKeyId, findSiteKeyDependentData: async () => false });
  if (ensured.action === "invalid" || ensured.action === "refuse") {
    throw new Error(`could not prepare the new site's key to store its access tokens (${ensured.action})`);
  }
  const { sealer, keyring } = sealerFor(siteKeyId);
  const key = await keyring.activeKey({});
  const file: PendingTokensFile = { version: 1, tokens: {} };
  for (const [pluginId, token] of Object.entries(tokens)) {
    file.tokens[pluginId] = await sealer.seal({ plaintext: token, key, aad: pendingTokenAad({ pluginId }) });
  }
  writePendingTokensFile({ siteDir, file });
}

/**
 * Site key recovery: moves the waiting tokens onto the new key. A token that already opens stays, one
 * that opens under the previous key moves (opened again before it is written), anything else is
 * counted and left in the file. No file means nothing to do.
 *
 * @throws The file could not be read or rewritten; it is then unchanged.
 * @complexity At most two opens and one seal per token, one small file rewrite.
 */
export async function resealPendingAgentPluginTokens(
  required: {
    siteDir: string;
    sealer: SecretSealerPort;
    key: Awaited<ReturnType<SiteSecretSealer["keyring"]["activeKey"]>>;
    previous: SecretSealerPort;
  },
  _optional: Record<string, never> = {},
): Promise<{ resealed: number; unreadable: number }> {
  const found = readPendingTokens({ target: path.join(required.siteDir, PENDING_AGENT_PLUGIN_TOKENS_FILENAME) });
  if (found === "absent") return { resealed: 0, unreadable: 0 };
  if (typeof found === "string") return { resealed: 0, unreadable: 1 };
  const tokens: Record<string, SealedSecret> = { ...found };
  let resealed = 0;
  let unreadable = 0;
  for (const [pluginId, sealed] of Object.entries(tokens)) {
    const aad = pendingTokenAad({ pluginId });
    if (await openedToken({ sealer: required.sealer, sealed, aad }) !== undefined) continue;
    const token = await openedToken({ sealer: required.previous, sealed, aad });
    if (token === undefined) {
      unreadable += 1;
      continue;
    }
    const moved = await required.sealer.seal({ plaintext: token, key: required.key, aad });
    if (await required.sealer.open({ sealed: moved }, { aad }) !== token) throw new Error("Credential recovery verification failed");
    tokens[pluginId] = moved;
    resealed += 1;
  }
  if (resealed > 0) writePendingTokensFile({ siteDir: required.siteDir, file: { version: 1, tokens } });
  return { resealed, unreadable };
}

/** How many waiting tokens open under this sealer; `undefined` when none are waiting. A file that
 *  cannot be read proves nothing and counts none. Changes nothing.
 *  @complexity One open per pending token. */
export async function checkPendingAgentPluginTokens({ siteDir, sealer }: { siteDir: string; sealer: SecretSealerPort }, _optional = {}): Promise<{ opens: number } | undefined> {
  const found = orFallbackSync({
    work: () => readPendingTokens({ target: path.join(siteDir, PENDING_AGENT_PLUGIN_TOKENS_FILENAME) }),
    fallback: "invalid",
    step: "read pending credential inventory",
  });
  if (typeof found === "string") return undefined;
  const entries = Object.entries(found);
  let opens = 0;
  for (const [pluginId, sealed] of entries) {
    if (await openedToken({ sealer, sealed, aad: pendingTokenAad({ pluginId }) }) !== undefined) opens += 1;
  }
  return entries.length === 0 ? undefined : { opens };
}

// JSON syntax failures have a separate status so boot can describe the cause accurately.
/** The file's sealed tokens by plugin id; `invalid` when its text is not a pending-tokens file.
 *  @throws The file is there but could not be read. */
function readPendingTokens({ target }: { target: string }, _optional = {}): PendingTokensFile["tokens"] | "absent" | "invalid-json" | "invalid" {
  let raw: string;
  try {
    raw = fs.readFileSync(target, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    throw err;
  }
  try {
    const tokens = (JSON.parse(raw) as Partial<PendingTokensFile> | null)?.tokens;
    return tokens && typeof tokens === "object" && !Array.isArray(tokens) ? tokens : "invalid";
  } catch {
    return "invalid-json";
  }
}

async function openedToken({ sealer, sealed, aad }: { sealer: SecretSealerPort; sealed: SealedSecret; aad: string }, _optional = {}): Promise<string | undefined> {
  return orFallback({
    work: () => sealer.open({ sealed }, { aad }),
    fallback: undefined,
    step: "check pending credential readability",
  });
}

/** Writes the file 0600 via a temp file and rename, so a rewrite never leaves it half-written and
 *  never inherits a wider mode from the file it replaces. */
function writePendingTokensFile({ siteDir, file }: { siteDir: string; file: PendingTokensFile }, _optional = {}): void {
  writeJsonFileAtomic({ filePath: path.join(siteDir, PENDING_AGENT_PLUGIN_TOKENS_FILENAME), data: file, fs: createNodeAtomicFilesystem({}, {}) }, { mode: 0o600 });
}

/**
 * The plugin ids `siteDir`'s pending file holds a token for, without opening any. Empty for a
 * missing file or one that is not valid JSON. Boot keeps the env token import off these
 * (`bootstrap.ts`), so an ambient token never takes the place of the one chosen at create time.
 *
 * @throws The file is there but could not be read, so which plugins it names is unknown.
 * @complexity One small file read.
 */
export function listPendingAgentPluginTokenIds({ siteDir }: { siteDir: string }, _optional = {}): ReadonlySet<string> {
  const found = readPendingTokens({ target: path.join(siteDir, PENDING_AGENT_PLUGIN_TOKENS_FILENAME) });
  return new Set(typeof found === "string" ? [] : Object.keys(found));
}

export interface PendingTokenLog {
  info(message: string): void;
  warn(message: string): void;
}

/**
 * Boot: opens `siteDir`'s pending tokens with this site's sealer and passes each to `importToken`.
 * The file is deleted once every token was handled (saved, or the row already had a credential); a
 * token whose import threw stays for the next boot. A file with invalid JSON or a missing token map, or a token that
 * will not open, is removed with a warning, since no later boot could use it either. A file that
 * cannot be read is kept. Never throws.
 *
 * @complexity One open and one import per pending token.
 */
export async function applyPendingAgentPluginTokens(
  required: {
    siteDir: string;
    sealer: SecretSealerPort;
    importToken: ({ pluginId, token }: { pluginId: string; token: string }, optional?: Record<string, never>) => Promise<"saved" | "saved-left-off" | "already-connected">;
    log: PendingTokenLog;
  },
  _optional: Record<string, never> = {},
): Promise<void> {
  const target = path.join(required.siteDir, PENDING_AGENT_PLUGIN_TOKENS_FILENAME);
  const tokens = readPendingTokensForBoot({ target, log: required.log });
  if (tokens === undefined) return;
  const remaining: Record<string, SealedSecret> = {};
  for (const [pluginId, sealed] of Object.entries(tokens)) {
    if (await applyPendingToken({ required, log: required.log, pluginId, sealed })) remaining[pluginId] = sealed;
  }
  if (Object.keys(remaining).length === 0) {
    fs.rmSync(target, { force: true });
    return;
  }
  writePendingTokensFile({ siteDir: required.siteDir, file: { version: 1, tokens: remaining } });
}

/** The pending file's contents, or undefined when there is nothing to import this boot. A failed read
 *  keeps the file, because a later boot may read it; only contents that can never parse are removed. */
function readPendingTokensForBoot({ target, log }: { target: string; log: PendingTokenLog }, _optional = {}): PendingTokensFile["tokens"] | undefined {
  let found: ReturnType<typeof readPendingTokens>;
  try {
    found = readPendingTokens({ target });
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    log.warn(`[agent-plugins] could not read ${target} (${code}); it was kept and will be tried again next start.`);
    return undefined;
  }
  if (found === "absent") return undefined;
  if (typeof found !== "string") return found;

  // Recovery uses the same reader but keeps invalid records for its inventory.
  const reason = found === "invalid-json" ? "is not valid JSON" : "does not contain a pending token map";
  log.warn(`[agent-plugins] ${target} ${reason}; removing it. Connect the plugin from chat instead.`);
  fs.rmSync(target, { force: true });
  return undefined;
}

/** Handle one sealed credential; true retains it for retry, false consumes it. O(1) plus import I/O. */
async function applyPendingToken(
  { required, log, pluginId, sealed }: {
    required: Parameters<typeof applyPendingAgentPluginTokens>[0];
    log: PendingTokenLog;
    pluginId: string;
    sealed: SealedSecret;
  },
  _options = {},
): Promise<boolean> {
  let token: string;
  try {
    token = await required.sealer.open({ sealed }, { aad: pendingTokenAad({ pluginId }) });
  } catch {
    log.warn(`[agent-plugins] the access token saved for '${pluginId}' when this site was created does not open with this site's key; it was dropped. Connect '${pluginId}' from chat instead.`);
    return false;
  }
  try {
    const outcome = await required.importToken({ pluginId, token });
    if (outcome === "saved") log.info(`[agent-plugins] connected '${pluginId}' with the access token given when this site was created.`);
    if (outcome === "saved-left-off") log.info(`[agent-plugins] saved the access token given for '${pluginId}' when this site was created; it stays off because an operator turned it off.`);
  } catch {
    // Importer failures may echo the token; retain retry state without logging their text.
    log.warn(`[agent-plugins] could not connect '${pluginId}' with the access token given when this site was created (will retry next start).`);
    return true;
  }
  return false;
}
