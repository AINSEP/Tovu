import type { HumanConfirmSurfaceDeps } from '@jini-ai/core/contracts/site/daemon-surface-exchanges';
import { requireMarkupApproval, markupResources } from '../../contracts/core/review-authored-markup.js';
import { isThemeMarkup } from '@tovu/contracts/html-consent-warning';
import { requireInputRecord, requireString, withSchemaOnRejection, type AgentToolDefinition, type BatchItemResult, type ToolRegistration } from '@jini-ai/core';
import { createChainedBatchHandler } from '@jini-ai/core/approval-batch-chain';
import { adaptLegacyAuthorize, requireToolPermission } from '@jini-ai/cms/core';
import { assertThemeFileWritable, findThemeOrThrow, isShapeRejection, type ThemeToolDeps } from './asset-operations.js';
import { readThemeFileVersion } from "@jini-ai/cms/themes/files/atomic-write";
import { themeFileWritePorts } from "./theme-file-write-ports.js";
import { validateThemeFileWrite } from "./theme-file-writing.js";
import { THEME_FILE_CHANGED_MESSAGE, ThemeFileChangedError } from './theme-file-errors.js';
import { runReviewedThemeFileWrite } from '@jini-ai/cms/themes/files/reviewed-write';
import { THEME_WRITE_PERMISSION } from './agent-tools.js';
import { syncThemeRoster } from '@jini-ai/cms/themes/preview/roster';
import { themeRosterPorts } from "./theme-roster-ports.js";
import { THEME_CONTENT_REPLACEMENT_TOOL_IDS } from '../../contracts/core/tool-metadata/theme.js';

const CONTENT_TOOLS: ReadonlySet<string> = new Set(THEME_CONTENT_REPLACEMENT_TOOL_IDS);

type PreparedThemeFile = {
  file: { themeDir: string; themesRoot: string; relativePath: string };
  target: string; version: string | null; index: number;
};

/** Theme replacements reuse Jini's prepare/run lifecycle for single calls and complete batches; items of one batch that
 * write the same file apply in order, each pinned to the version the previous item's own write committed.
 * Paths and permission are checked before effects; the original handler rechecks its domain rules.
 * Ordinary new and byte-identical writes run directly too. The persistence owner's SHA-256 version pins
 * the destination without buffering it; no remembered permission widens a later batch.
 * @param required - Domain registrations, current theme registry and schema catalog.
 * @returns Registrations retaining their single-call results and one combined batch preflight.
 * @throws Input/permission/I/O failures before effects, including a destination changed since preparation.
 * @complexity O(registrations) setup; each call reads selected destination bytes twice in O(1) space.
 */
export function protectThemeFileTools(
  { registrations, deps, catalog, surfaces }: { registrations: ToolRegistration[]; deps: ThemeToolDeps; catalog: ReadonlyMap<string, AgentToolDefinition>; surfaces?: HumanConfirmSurfaceDeps },
  _options = {},
): ToolRegistration[] {
  return registrations.map(registration => {
    const toolId = registration.descriptor.id;
    if (!CONTENT_TOOLS.has(toolId)) return registration;
    return { ...registration, handler: async (ctx, options) => {
      let nextIndex = 0;
      const staleItems = new Set<number>();
      const handle = createChainedBatchHandler<PreparedThemeFile, string>({
        prepare: async ({ ctx }) => {
          const input = requireInputRecord({ input: ctx.input });
          // These five catalog contracts require string fields. Reuse their declared requirements
          // so an invalid payload cannot reach authorization or any replacement effect.
          const schema = registration.descriptor.inputSchema as { required: readonly string[] };
          for (const key of schema.required) requireString({ input, key }, { allowEmpty: key === 'newString' });
          const themeId = requireString({ input, key: 'themeId' });
          const relativePath = requireString({ input, key: 'path' });
          await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
            principalId: ctx.principal.id, permission: THEME_WRITE_PERMISSION }, { entityType: 'theme', entityId: themeId });
          return withSchemaOnRejection({ toolId, catalog, isShapeRejection: ({ error }) => isShapeRejection({ error }), fn: async () => {
            syncThemeRoster({ ...themeRosterPorts, themes: deps.themes, themesDir: deps.themesDir });
            const theme = findThemeOrThrow({ routeDeps: deps, themeId });
            assertThemeFileWritable({ theme, relativePath });
            const file = { themeDir: theme.dir, themesRoot: deps.themesDir, relativePath };
            const version = readThemeFileVersion({ ...file, ports: themeFileWritePorts });
            if (toolId === 'theme_write_file') {
              const content = requireString({ input, key: 'content' });
              // Check every complete replacement before the batch writes its first file.
              validateThemeFileWrite({ ...file, content }, { overwriteOversized: input.overwriteOversized === true });
              // Full replacements must all clear review before any item in the batch can write.
              if (isThemeMarkup({ path: relativePath })) {
                await requireMarkupApproval({
                  ctx, surfaces, toolId, target: relativePath, resources: markupResources({ html: content }),
                }, options);
              }
            }
            return { file, ...version, index: nextIndex++ };
          } });
        },
        // Revisions keep the old bytes, so ordinary file edits remain direct.
        // The version pin still matters without a review gap: batch preparation and asynchronous
        // import downloads can yield before persistence. Never overwrite an intervening change.
        run: async ({ ctx, prepared }, options) => {
          try {
            const current = readThemeFileVersion({ ...prepared.file, ports: themeFileWritePorts });
            if (current.target !== prepared.target || current.version !== prepared.version) throw new ThemeFileChangedError();
            const { result, committedVersion } = await runReviewedThemeFileWrite({ prepared, run: async () => registration.handler(ctx, options) });
            return { output: result, committed: committedVersion };
          } catch (error) {
            if (error instanceof ThemeFileChangedError) staleItems.add(prepared.index);
            throw error;
          }
        },
        // Items that write the same real file chain: the next one is pinned to what this one's own write committed,
        // so an earlier edit of the same call is never taken for a foreign change, and a real foreign change still is.
        targetKey: ({ prepared }) => prepared.target,
        successor: ({ prepared, committed, previous }) => ({ ...prepared, version: committed ?? previous.version }),
      }, { targetNoun: 'file' });
      const output = await handle(ctx, options);
      if (staleItems.size === 0) return output;
      // A stale single write rejects above. A batch needs the theme-owned recovery instruction
      // because Jini presents fixed generic copy for every caught item failure.
      const batch = output as { batch: true; total: number; results: BatchItemResult[] };
      return {
        ...batch,
        results: batch.results.map(item => staleItems.has(item.index)
          ? { ...item, error: THEME_FILE_CHANGED_MESSAGE }
          : item),
      };
    } };
  });
}
