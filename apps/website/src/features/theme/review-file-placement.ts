import type { ToolExecutionContext, ToolExecutionOptions } from "@jini-ai/core";
import type { HumanConfirmSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { isThemeMarkup } from "@tovu/contracts/html-consent-warning";
import { readThemeFileVersion } from "@jini-ai/cms/themes/files/atomic-write";
import { markupResources, requireMarkupApproval } from "../../contracts/core/review-authored-markup.js";
import { readThemeFile } from "./theme-files.js";
import { themeFileWritePorts } from "./theme-file-write-ports.js";
import { ThemeFileChangedError } from "./theme-file-errors.js";

/** A new destination can make existing markup load in a different document. Pin the source and
 * destination through the review wait so a changed file never inherits the earlier decision. */
export async function reviewFilePlacement(
  { ctx, surfaces, toolId, source, destination }: {
    ctx: ToolExecutionContext; surfaces?: HumanConfirmSurfaceDeps; toolId: string;
    source: { themeDir: string; themesRoot: string; relativePath: string };
    destination: { themeDir: string; themesRoot: string; relativePath: string };
  },
  options?: ToolExecutionOptions,
): Promise<void> {
  if (!isThemeMarkup({ path: destination.relativePath })) return;
  const original = { ...source, ports: themeFileWritePorts };
  const target = { ...destination, ports: themeFileWritePorts };
  const sourceBefore = readThemeFileVersion(original);
  const targetBefore = readThemeFileVersion(target);
  if (sourceBefore.version === null || sourceBefore.target === targetBefore.target || sourceBefore.version === targetBefore.version) return;
  const resources = markupResources({ html: readThemeFile(source) });
  if (resources.length === 0) return;
  await requireMarkupApproval({ ctx, surfaces, toolId, target: destination.relativePath, resources }, options);
  const sourceAfter = readThemeFileVersion(original);
  const targetAfter = readThemeFileVersion(target);
  if (sourceBefore.target !== sourceAfter.target || sourceBefore.version !== sourceAfter.version ||
      targetBefore.target !== targetAfter.target || targetBefore.version !== targetAfter.version) {
    throw new ThemeFileChangedError();
  }
}
