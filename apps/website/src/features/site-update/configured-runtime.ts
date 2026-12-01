/**
 * @file Binds the site-update runtime to a configured release feed. The feed URL comes from host config only
 * (no default URL, ever); the JSON fetcher is injected, so constructing the feed performs no I/O.
 */
import { createGithubReleaseFeed, type GithubReleaseFeedRequired } from "./github-release-feed.js";
import type { ReleaseFeedPort } from "@jini-ai/devops/deploy";

export interface ConfiguredSiteUpdateRequired {
  /** Absent or blank means updates are not configured; there is no default URL. */
  config: { feedUrl?: string | undefined };
  getJson: GithubReleaseFeedRequired["getJson"];
}

/**
 * @returns The configured release feed, or null when no feed URL is configured (there is no default URL, ever).
 * @complexity O(1); builds the feed without calling it.
 */
export function createConfiguredReleaseFeed({ config, getJson }: ConfiguredSiteUpdateRequired, _optional = {}): ReleaseFeedPort | null {
  const feedUrl = config.feedUrl?.trim() ?? "";
  if (feedUrl === "") return null;
  return createGithubReleaseFeed({ feedUrl, getJson });
}
