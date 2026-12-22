/**
 * @file Bundled plugin publisher-ID upgrade (r62t-rsy-7 "Installed plugin ID upgrade", owner decision:
 * a Tovu-owned maintenance step with verified bundled replacements).
 *
 * `@jini-ai/agent-plugins` 0.7.3 renamed 25 bundled packages from `tovu/<id>` to `jini/<id>`. The
 * local name (`cloudflare`) did not change, so Jini's install admission sees a different publisher
 * in the same slot and refuses the canonical package (`PLUGIN_ID_CONFLICT`). Without this step every
 * existing site keeps its pre-rename copy forever and logs one seed failure per plugin per boot.
 *
 * The step runs just before seeding. For each renamed local id it moves the installed pre-rename
 * revision out of the live package root, but only when that revision is PROVABLY the one a Tovu
 * build shipped:
 * 1. its manifest declares exactly the pre-rename id (`tovu/<id>`), not some other publisher;
 * 2. its digest is the one the bundled-digest ledger recorded, i.e. a Tovu build's own seed put it
 *    there (an upload or a different build's copy is not in the ledger);
 * 3. re-packing its files reproduces that digest, so nobody edited it after install;
 * 4. this build's bundled source really ships the canonical id, so seeding has a replacement.
 * Anything else is left exactly where it is and reported in plain words; the site keeps using it.
 *
 * Only the package bytes move. Activation is keyed by the short name and the plugin's `data/` and
 * `memory/` folders sit beside `package/`, so the owner's switch, settings, data and memory stay.
 * The moved copy is kept under `<workspace>/.bundled-id-upgrade/<id>/<digest>` (dot-prefixed, so the
 * package index never reads it as a plugin) and is put back when the replacement does not seed.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { resolveProductRoot } from "#src/platform/site-dir/product-root";
import { seedWithBundledIdUpgrade, type BundledPluginRenames } from "@jini-ai/agent-plugins/site/bundled-id-upgrade";

/** The renamed ids are plugin data, so they ship beside the overlays (which the server build already
 * copies), not in core source. Resolved from the product root on purpose: the overlays-dir env
 * override swaps host guidance and must not change which installed copies an upgrade may move. */
const RENAMED_IDS_FILE = path.join(resolveProductRoot({}), "content", "agent-plugin-overlays", "renamed-bundled-ids.json");

/** The value as a non-empty list of distinct, non-blank strings, or null. */
function asIdList({ ids }: { ids: unknown }): string[] | null {
  if (!Array.isArray(ids) || ids.length === 0) return null;
  const named = ids.every(id => typeof id === "string" && id.trim() !== "");
  return named && new Set(ids).size === ids.length ? ids : null;
}

/** Reads the shipped rename list. A damaged file throws: silently upgrading nothing would leave
 * every old site keeping its pre-rename copies with no explanation.
 * @complexity O(file size). */
export function readRenamedBundledIds({ file }: { file: string }, _optional: Record<string, never> = {}): string[] {
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { schemaVersion?: unknown; ids?: unknown } | null;
  const ids = parsed?.schemaVersion === 1 ? asIdList({ ids: parsed.ids }) : null;
  if (ids) return ids;
  throw new Error(`Renamed plugin id list ${file} must be {"schemaVersion": 1, "ids": [distinct plugin ids]}.`);
}

/** Local id -> the pre-rename and canonical publisher-qualified ids. The exact map stays in Tovu. */
export const RENAMED_BUNDLED_PLUGIN_IDS: BundledPluginRenames = new Map(
  readRenamedBundledIds({ file: RENAMED_IDS_FILE }).map(id => [id, { from: `tovu/${id}`, to: `jini/${id}` }]),
);

/** Held-reason wording for a copy the bundled-digest ledger does not name (not one Tovu's own build installed). */
const LEDGER_MISMATCH_REASON = "its installed copy is not the one Tovu installed from its own build";

/** Jini's locked move/seed/put-back window with Tovu's rename map and wording; the host injects the
 * lock effect and the seed. If the installed-package listing fails, nothing is moved and seeding still
 * runs. Listing failed before anything moved: seeding below reports each affected plugin itself.
 * @complexity as `seedWithBundledIdUpgrade`. */
export function seedWithTovuRenamedBundledPlugins<R extends { readonly outcomes: readonly { readonly pluginId: string; readonly status: string }[] }>(
  required: Omit<Parameters<typeof seedWithBundledIdUpgrade<R>>[0], "renamed" | "ledgerMismatchReason">,
  _optional: Record<string, never> = {},
) {
  return seedWithBundledIdUpgrade<R>({ ...required, renamed: RENAMED_BUNDLED_PLUGIN_IDS, ledgerMismatchReason: LEDGER_MISMATCH_REASON });
}
