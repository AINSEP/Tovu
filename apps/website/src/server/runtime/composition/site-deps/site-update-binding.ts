/** Self-hosted update checks require an explicit host, feed URL and running version. */
import type { HttpClientPort, IdGenerator } from "@jini-ai/core/primitives";
import { createSelfHostedCheckRuntime } from "#src/features/site-update/self-hosted-host";
import type { SiteUpdateCheckRuntime } from "#src/features/site-update/tools";
import { runningVersionFrom } from "../build-constants.js";

interface SiteUpdateBindingRequired {
  env: Readonly<Record<string, string | undefined>>;
  ids: IdGenerator;
  /** JSON over guarded outbound HTTP; rejects non-2xx and malformed responses. */
  getJson: (required: { url: string }, optional?: { signal?: AbortSignal | undefined }) => Promise<unknown>;
}

/** Construction performs no network calls. Desktop updates belong to the desktop main. */
export function bindSiteUpdateRuntime(required: SiteUpdateBindingRequired, _optional = {}): SiteUpdateCheckRuntime | null {
  const { env, ids, getJson } = required;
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
