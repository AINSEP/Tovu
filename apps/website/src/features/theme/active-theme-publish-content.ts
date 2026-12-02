import path from "node:path";

import { PresentationSettingsNotFoundError, PresentationSettingsValidationError, setActiveTheme } from "@jini-ai/cms/presentation";

import { PublishContentApplyRowError } from "@jini-ai/cms/publish/transfer";
import { createRepoPublishHandler, gatewayDeps } from "@jini-ai/cms/publish/content/repo-handler";
import type { PublishContentContributor } from "@jini-ai/cms/publish/content/type-registry";
import type { ActiveThemePublishPorts, DiscoveredThemeView } from "#src/platform/publish-contracts";

import { writableThemeIds } from "./active-theme.js";
import { RENAMED_THEME_IDS, themeIdCandidates } from "#src/contracts/core/theme-ids";

/** The slice of the host's publish bag this file reads. The host registry (`features/publish-content/type-registry.ts`) is
 *  instantiated with the full product bag, which satisfies this slice, so this file names no other feature. */
type ActiveThemeBag = { readonly "active-theme": ActiveThemePublishPorts };

/**
 * @file `active-theme` on the publish factory (`features/publish-content/repo-handler.ts`): which
 * theme the live site shows. Without it a published theme sits unused (plan §1 `site-setting` row).
 *
 * One entity per site, id {@link ACTIVE_THEME_ID}. The live value is `presentation_settings`, written
 * through Jini's `setActiveTheme` — the same chokepoint as the admin's theme switch, under the same
 * `theme.set` permission. (`core.presentation.activeThemeId` in the settings ledger is a global-scope
 * mirror, not the source of truth.)
 *
 * The id is packed under its current name (`basic` travels as `tovu-theme`), so a site still holding
 * the old id hashes the same. On arrival the first candidate folder this site has wins
 * (`theme-id-aliases.ts`); with none, the row is refused rather than switching the live site to a
 * theme it cannot render. That check runs at apply, not precheck: `dependsOn: ["theme-files"]` puts
 * the theme's own files first in the same run. Version is `updatedAt` in milliseconds — the row has no
 * counter.
 */

export const ACTIVE_THEME_ID = "site";

export interface ActiveThemeRow {
  readonly id: string;
  readonly label: string;
  readonly themeId: string;
  /** The theme's `<tier>/<folder>` (its `theme-files` key), or `null` when this site has no such folder. */
  readonly tree: string | null;
  /** The theme's `theme.json` name, for the publish dialog only — never packed, so never hashed. */
  readonly themeName: string | null;
  readonly version: number;
}

type Ports = ActiveThemeBag["active-theme"];

/** @complexity O(themes). */
function installedTheme({ ports, themeId }: { ports: Ports; themeId: string }, _optional = {}): DiscoveredThemeView | undefined {
  // Use alias priority, as the renderer does, instead of discovery order (basic sorts first).
  for (const id of themeIdCandidates({ id: themeId })) {
    const theme = ports.themes.find(t => t.status === "valid" && t.manifest.id === id);
    if (theme) return theme;
  }
  return undefined;
}

/** @complexity O(1). */
function treeOf({ theme }: { theme: DiscoveredThemeView | undefined }, _optional = {}): string | null {
  return theme ? `${path.basename(path.dirname(theme.dir))}/${path.basename(theme.dir)}` : null;
}

/** @complexity O(1). */
function nameOf({ theme }: { theme: DiscoveredThemeView | undefined }, _optional = {}): string | null {
  const name: unknown = theme?.manifest.name;
  return typeof name === "string" && name.trim().length > 0 ? name.trim() : null;
}

/** @complexity one indexed read plus O(themes). */
async function findActiveTheme({ ports, workspaceId, id }: { ports: Ports; workspaceId: string; id: string }, _optional: Record<string, never> = {}): Promise<ActiveThemeRow | null> {
  if (id !== ACTIVE_THEME_ID) return null;
  const record = await ports.presentation.findByWorkspaceId({ workspaceId });
  if (!record) return null;
  const themeId = RENAMED_THEME_IDS[record.activeThemeId] ?? record.activeThemeId;
  const theme = installedTheme({ ports, themeId });
  return { id, label: themeId, themeId, tree: treeOf({ theme }), themeName: nameOf({ theme }), version: Date.parse(record.updatedAt) || 0 };
}

/** Plain refusal, rewritten for the owner by `ui/report-rows.ts`. */
const notInstalled = ({ themeId }: { themeId: string }, _optional = {}) => `active theme '${themeId}' is not installed at this destination`;

export const contributeActiveThemePublish = (): PublishContentContributor<ActiveThemeBag> =>
  createRepoPublishHandler<ActiveThemeRow, Ports, ActiveThemeBag>({
    entityType: "active-theme",
    coversTables: ["presentation_settings"],
    permission: "theme.set",
    dependsOn: ["theme-files"],
    ports: ({ deps }, _optional = {}) => deps.ports["active-theme"],
    list: async ({ ports: p, workspaceId }) => {
      const row = await findActiveTheme({ ports: p, workspaceId, id: ACTIVE_THEME_ID });
      return row ? [row] : [];
    },
    find: ({ ports, workspaceId, id }) => findActiveTheme({ ports, workspaceId, id }),
    fields: { id: "local", label: "provenance", themeId: "transferred", tree: "provenance", themeName: "local", version: "local" },
    // The dialog names the row "Tovu Theme", not the id `label` still packs (so hashes stay put).
    displayLabel: ({ row }, _optional = {}) => row.themeName ?? undefined,
    references: ({ entity }) => (typeof entity.state.tree === "string" ? [{ entityType: "theme-files", key: entity.state.tree }] : []),
    write: async ({ ports, deps, workspaceId, state, principalId }) => {
      const themeId = state.themeId as string;
      const { authorize } = gatewayDeps({ deps, entityType: "active-theme" });
      const auth = await authorize({ principalId, permission: "theme.set", workspaceId, entityType: "presentation" });
      if (!auth.allowed) {
        throw new PublishContentApplyRowError({ rowOutcome: "blocked", message: `principal '${principalId}' is not authorized for 'theme.set' (${auth.reason})` });
      }
      const available = writableThemeIds({ themes: [...ports.themes] });
      const activeThemeId = themeIdCandidates({ id: themeId }).find((candidate) => available.includes(candidate));
      if (!activeThemeId) throw new PublishContentApplyRowError({ rowOutcome: "blocked", message: notInstalled({ themeId }) });
      const { settings } = await setActiveTheme({
        deps: { repo: ports.presentation, clock: deps.clock, availableThemeIds: available },
        input: { workspaceId, activeThemeId },
      });
      // `setActiveTheme` stamps updatedAt via the kernel's nowIso (`new Date(ms).toISOString()`, which
      // throws on an invalid time), so it always parses; no NaN fallback is needed here, unlike the read
      // path in findActiveTheme, which sees whatever a stored row carries.
      return { version: Date.parse(settings.updatedAt) };
    },
    errors: { blocked: [PresentationSettingsNotFoundError, PresentationSettingsValidationError] },
  });
