/** @file Opt-in self-hosted release checks. Desktop updates have no shipped supervisor binding. */
import type { HttpClientPort, IdGenerator } from "@jini-ai/core/primitives";
import { createSelfHostedCheckRuntime } from "#src/features/site-update/self-hosted-host";
import type { SiteUpdateCheckRuntime } from "#src/features/site-update/tools";
// The running version (`TOVU_VERSION`, else the image tag without a leading `v`) is shared with incident records.
import { runningVersionFrom } from "../build-constants.js";

export interface SiteUpdateBindingRequired {
  env: Readonly<Record<string, string | undefined>>;
  ids: IdGenerator;
  /** JSON over the guarded outbound HTTP client; throws on a non-2xx answer. Used for the release feed. */
  getJson: (required: { url: string }, optional?: { signal?: AbortSignal | undefined }) => Promise<unknown>;
}

/** Returns a check-only runtime when the operator configured a self-hosted feed and version. */
export function bindSiteUpdateRuntime({ env, ids, getJson }: SiteUpdateBindingRequired, _optional = {}): SiteUpdateCheckRuntime | null {
  const version = runningVersionFrom(env);
  if (env["TOVU_UPDATE_HOST"] !== "self-hosted" || version === null) return null;
  return createSelfHostedCheckRuntime({ runningVersion: version, config: { feedUrl: env["TOVU_UPDATE_FEED_URL"] }, getJson, ids });
}

/** JSON GET over the guarded outbound client: a non-2xx or non-JSON answer throws, so a check says "could not check". */
export function createHttpJsonGetter({ client }: { client: HttpClientPort }, _optional = {}): SiteUpdateBindingRequired["getJson"] {
  return async ({ url }, optional) => {
    const response = await client.send({ request: { url, method: "GET", headers: { accept: "application/vnd.github+json, application/json", "user-agent": "tovu-site-update" }, idleTimeoutMs: 10_000, ...(optional?.signal ? { signal: optional.signal } : {}) } });
    if (response.status < 200 || response.status >= 300) throw new Error(`The update server answered ${response.status}.`);
    return JSON.parse(response.bodyText) as unknown;
  };
}
