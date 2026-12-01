import { defineSecretCardTool, type SecretCardForm } from "@jini-ai/ui/mcp-ui/secret-card";
import { askThenReport } from "@jini-ai/daemon/surface-exchanges";
import { credentialText } from "@tovu/contracts/credential-copy";
import type { ToolExecutionContext, ToolExecutionOptions } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { SECRET_FORM_CARD_DEFINITIONS } from "#src/contracts/headless/index";
import type { CreateSiteForOwnerResult } from "./site-admin.js";
import type { SitesToolDeps } from "./deps.js";
import { sitesToolCopy } from "./tool-copy.js";

type Plugins = Awaited<ReturnType<NonNullable<SitesToolDeps["listTokenSignInPlugins"]>>>;
type CreateWithCredentials = (required: {
  adminPassword: unknown; agentPluginTokens: Record<string, unknown>; signal: AbortSignal;
}) => Promise<CreateSiteForOwnerResult>;

function credentialsForm(
  { name, locale, plugins }: { name: string; locale: string; plugins: Plugins },
  _optional = {},
): SecretCardForm {
  const copy = sitesToolCopy({ locale });
  const secretField = SECRET_FORM_CARD_DEFINITIONS.sites_create_site?.secretField;
  if (!secretField) throw new Error("Missing sites_create_site secret field definition");
  return {
    title: `${copy.credentials} · ${name}`,
    description: copy.credentialsHint,
    submitLabel: copy.create,
    cancelLabel: credentialText({ id: "cancel", locale }),
    text: { showSecret: credentialText({ id: "showSecret", locale }), hideSecret: credentialText({ id: "hideSecret", locale }) },
    fields: [
      { kind: "string", name: "adminPassword", label: copy.adminPassword, ...secretField, allowBlank: true },
      ...plugins.map(plugin => ({
        kind: "string" as const, name: `plugin.${plugin.pluginId}`,
        label: copy.pluginToken.replace("{plugin}", () => plugin.displayName), ...secretField, allowBlank: true,
      })),
    ],
    app: { appName: "tovu-sites-create-credentials", appVersion: "1" },
  };
}

/** The private form only forwards values from the held, principal-bound exchange. */
export function collectSiteCredentials(
  { name, locale, listPlugins, create, surfaces, ctx }: {
    name: string; locale: string; listPlugins: () => Promise<Plugins>; create: CreateWithCredentials;
    surfaces: AssistantSurfaceDeps; ctx: ToolExecutionContext;
  },
  options: ToolExecutionOptions = {},
): Promise<unknown> {
  const card = defineSecretCardTool({
    toolId: "sites_create_site",
    prepare: listPlugins,
    form: ({ prep }) => credentialsForm({ name, locale, plugins: prep }),
    save: ({ values, prep, signal }) => create({
      adminPassword: values.adminPassword,
      agentPluginTokens: Object.fromEntries(prep
        .map(({ pluginId }) => [pluginId, values[`plugin.${pluginId}`]] as const)
        .filter(([, token]) => typeof token === "string" && token !== "")),
      signal,
    }),
    result: ({ run }) => run.status === "saved"
      ? { ...run.saved.site, agentPluginTokens: run.saved.agentPluginTokens }
      : { created: false, status: run.status, ...(run.status === "failed" ? { message: run.safeMessage } : {}) },
    outcome: () => undefined,
  }, { uriHost: "tovu", text: { saveFailure: sitesToolCopy({ locale }).saveFailure } });
  return card.handler({ surfaceExchanges: surfaces.surfaceExchanges, askThenReport })(ctx, options);
}
