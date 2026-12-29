import type { ToolExecutionContext, ToolExecutionOptions } from '@jini-ai/core';
import type { HumanConfirmSurfaceDeps } from '@jini-ai/core/contracts/site/daemon-surface-exchanges';
import { readThemeFileVersion } from '@jini-ai/cms/themes/files/atomic-write';
import { isThemeMarkup } from '@tovu/contracts/html-consent-warning';
import { addedMarkupResources, markupResources, requireMarkupApproval } from '../../contracts/core/review-authored-markup.js';
import { assertNoRawExternalEmbeds } from './raw-embed-policy.js';
import type { DiscoveredTheme } from './theme.js';
import { ThemeFileChangedError } from './theme-file-errors.js';
import { themeFileWritePorts } from './theme-file-write-ports.js';

export type ThemeManifestRevision = ReturnType<typeof readThemeFileVersion>;

type ThemeLocation = { themeDir: string; themesRoot: string };

function manifestVersion(location: ThemeLocation): ThemeManifestRevision {
  return readThemeFileVersion({ ...location, relativePath: 'theme.json', ports: themeFileWritePorts });
}

export function assertThemeMarkupReviewCurrent(location: ThemeLocation, reviewed: ThemeManifestRevision): void {
  const current = manifestVersion(location);
  if (current.target !== reviewed.target || current.version !== reviewed.version) throw new ThemeFileChangedError();
}

function canReviewThemeMarkup(ctx: ToolExecutionContext, surfaces: HumanConfirmSurfaceDeps | undefined, options: ToolExecutionOptions | undefined): boolean {
  return Boolean(surfaces && options?.emitSurface && !ctx.run.scheduled);
}

/** A review can cover an introduced resource, while a manifest-managed resource still uses its consent gate. */
export async function reviewThemeMarkup(
  { ctx, surfaces, toolId, location, theme, relativePath, content, previousContent }: {
    ctx: ToolExecutionContext;
    surfaces?: HumanConfirmSurfaceDeps;
    toolId: string;
    location: ThemeLocation;
    theme: DiscoveredTheme;
    relativePath: string;
    content: string;
    previousContent?: string;
  },
  options?: ToolExecutionOptions,
): Promise<ThemeManifestRevision | undefined> {
  const interactive = canReviewThemeMarkup(ctx, surfaces, options);
  const managed = interactive ? (theme.manifest.scripts ?? []).map(({ src }) => src) : undefined;
  assertNoRawExternalEmbeds({ relativePath, content }, { reviewedManagedSources: managed });
  if (!isThemeMarkup({ path: relativePath }) || (!interactive && !ctx.run.scheduled)) return undefined;
  const resources = previousContent === undefined
    ? markupResources({ html: content })
    : addedMarkupResources({ before: previousContent, after: content });
  if (!resources.length) return undefined;
  const reviewed = manifestVersion(location);
  await requireMarkupApproval({ ctx, surfaces, toolId, target: relativePath, resources }, options);
  assertThemeMarkupReviewCurrent(location, reviewed);
  return reviewed;
}
