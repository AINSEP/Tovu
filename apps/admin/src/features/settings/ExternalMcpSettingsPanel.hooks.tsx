import { useExternalMcpAddForm as jiniUseExternalMcpAddForm, useExternalMcpDriftCopy as jiniUseExternalMcpDriftCopy, type ExternalMcpAddFormController } from "@jini-ai/mcp/react/external-mcp/ExternalMcpSettingsPanel.hooks";
import { useWiredSourceConfigAddForm, type SourceConfigDependencies, type SourceConfigItem } from "@jini-ai/ui";

import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";

import { t as tExternalMcp } from "@jini-ai/admin/screens/settings/external-mcp-i18n";
import {
  buildExternalMcpFieldSpecs,
  resolveExternalMcpEffectiveAuthMode,
  resolveExternalMcpEffectiveTransport,
} from "@jini-ai/admin/screens/settings/rules";

import { type Translate } from '@jini-ai/core/text';
/**
 * @file `ExternalMcpSettingsPanel.tsx`'s own derived-value logic, split out per the
 * `<Name>.tsx`/`<Name>.hooks.tsx` pattern `TabBar.tsx`/`TabBar.hooks.tsx` establishes (admin
 * TSX-logic-sweep, 2026-09-05) — this repo's rule that a `.tsx` file carries no functions or derived
 * logic of its own.
 */

/** Bind the shared admin drift dictionary to the operator's locale. */
export function useExternalMcpDriftCopy(): Translate {
  return jiniUseExternalMcpDriftCopy({ useLocaleHook: useAdminLocale, translate: tExternalMcp });
}

/** Jini owns draft reset and reactive field specs; the host supplies locale and field policy. */
export function useExternalMcpAddForm(input: {
  dependencies: SourceConfigDependencies<SourceConfigItem>;
  list: { addSourceToList: (source: SourceConfigItem) => void };
}): ExternalMcpAddFormController<ReturnType<typeof buildExternalMcpFieldSpecs>[number], ReturnType<typeof useWiredSourceConfigAddForm<SourceConfigItem>>> {
  // Pre-select sensible defaults the instant the form opens, so the two `select` fields never show
  // Jini's placeholder "Select…" state for a choice Tovu already has a real default for (matching
  // the server's own default-to-stdio/static_env behavior — see `rules.ts`'s
  // `resolveExternalMcpEffective*`). Guarded on "still blank" so it only ever runs on a fresh draft.
  return jiniUseExternalMcpAddForm({ ...input, useDriftCopyHook: useExternalMcpDriftCopy, useSourceConfigAddFormHook: useWiredSourceConfigAddForm<SourceConfigItem>, buildFieldSpecs: buildExternalMcpFieldSpecs, resolveTransport: resolveExternalMcpEffectiveTransport, resolveAuthMode: resolveExternalMcpEffectiveAuthMode });
}
