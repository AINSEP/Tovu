/**
 * @file The host binding of the plugins screens' rule functions: Jini's `createPluginRules`, called
 * once with this product's name, its plugins dictionary, its API error class and its shared error
 * fallback. The screens and hooks import the rule functions from here as plain functions.
 */
import { createPluginRules } from "@jini-ai/admin/screens/plugins/rules";
import { isProviderSettingRequired } from "@jini-ai/plugins/host";
import { ApiError, describeApiError as describeApiErrorDefault } from "../../lib/admin-http/request";
import { tPlugins } from "../../lib/i18n-common";

// The product name feeds the row copy Jini's `AgentPluginRow` renders. Its original rationale, kept here
// because the wording names this product:
// Compatibility first: "Not for this Tovu version" explains a switch that refuses to
// turn on, and "Needs …" names capabilities no other enabled plugin provides.
/** This product's request-layer error test, shared with the install controllers that Jini's hooks parameterise on it. */
export function isApiError(e: unknown): e is ApiError { return e instanceof ApiError; }

const rules = createPluginRules({
  productName: "Tovu",
  translate: tPlugins,
  describeApiError: describeApiErrorDefault,
  isApiError,
  isProviderSettingRequired,
});

/** The bound rule functions as one object: the Jini plugins components read them through `PluginRulesProvider`. */
export const pluginRules = rules;

export const {
  AGENT_PLUGINS_RESOURCE, describeApiError, pluginConflictLines, pluginQuarantineHeadline, pluginRowDetailView, pluginInstallPreviewDisplay, pluginToggleControl, pluginToggleAriaLabel, pluginRemoveBlocker, pluginRemoveAriaLabel, agentPluginDisplayName, buildAgentPluginDisableConfirmCopy, agentPluginWarningText, agentPluginCompatibilityLines, updatableAgentPluginDigest, providerSettingRequiredHere, toPackageFileView, packageFilesRead, packageFilesViewState,
} = rules;
