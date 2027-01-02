import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { bundledContributionSources } from "#src/features/agent-plugins/bundled-contribution-sources";
import { bundledAgentPluginsDir } from "#src/platform/site-dir/product-root";

/** The file a bundled plugin ships at its root to say which service hears about changed page addresses. */
export const URL_NOTIFICATIONS_FILENAME = "tovu-url-notifications.json";

const declaration = z.object({
  schemaVersion: z.literal(1),
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  label: z.string().min(1),
  endpoint: z.url({ protocol: /^https$/ }),
});

export interface UrlNotifier {
  /** Names the site setting (`site.<id>`) and the outbox event (`seo.<id>.submit`), so it never changes. */
  id: string;
  label: string;
  endpoint: string;
  namespace: string;
  eventName: string;
}

const loaded = new Map<string, UrlNotifier | null>();

/**
 * The service changed addresses are sent to, or `null` when no bundled plugin declares one. The
 * product ships its plugins read-only, so each source folder is read once.
 * @complexity O(p) plugin folders on the first call, then O(1).
 */
export function urlNotifier({ sourceRoot = bundledAgentPluginsDir() }: { sourceRoot?: string } = {}, _optional = {}): UrlNotifier | null {
  const known = loaded.get(sourceRoot);
  if (known !== undefined) return known;
  const [plugin] = bundledContributionSources({ sourceRoot, filename: URL_NOTIFICATIONS_FILENAME });
  const notifier = plugin ? read({ packageRoot: plugin.packageRoot }) : null;
  loaded.set(sourceRoot, notifier);
  return notifier;
}

function read({ packageRoot }: { packageRoot: string }, _optional = {}): UrlNotifier {
  const { id, label, endpoint } = declaration.parse(JSON.parse(readFileSync(path.join(packageRoot, URL_NOTIFICATIONS_FILENAME), "utf8")));
  return { id, label, endpoint, namespace: `site.${id}`, eventName: `seo.${id}.submit` };
}
