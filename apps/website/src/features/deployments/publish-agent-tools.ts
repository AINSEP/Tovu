import { buildStaticPublishRegistrations as buildWithPorts, buildPublishHostCredentialHandler as credentialWithPorts,
  staticPublishDerivedRisk } from '@jini-ai/devops/deploy/site/publish-agent-tools';
import { EXECUTE_STATIC_PUBLISH_SCHEMA } from '@jini-ai/devops/deploy/site/publish-tool-schema';
import type { AgentToolDefinition, ToolContributor } from '@jini-ai/core';
import type { AssistantSurfaceDeps } from '@jini-ai/core/contracts/site/daemon-surface-exchanges';
import type { StaticPublishToolDeps } from './publish-tool-deps.js';
import type { StaticPublishToolDeps as JiniStaticPublishToolDeps } from '@jini-ai/devops/deploy/site/publish-tool-deps';
import { staticPublishPorts } from './static-publish/adapter.js';
import { credentialStorePorts, describeCredential, hasDefaultForPublish, resolveForPublish, resolveDefaultForPublish } from './publish-credentials/store.js';
import { verificationPorts } from './static-publish/verify.js';
import { requireToolPermission } from '@jini-ai/core';
import { resolveOperatorLocale } from '@jini-ai/core/operator-locale';
import { plan as gatewayPlan, confirm as gatewayConfirm, execute as gatewayExecute } from '#src/contracts/core/gated-mutations/gateway';
import { planHashOf, resolveActorClassIdentity } from '#src/contracts/core/gated-mutations/composition';
import { checkToolPublishConsent } from './static-publish/publish-consent.js';
import { defineSecretCardTool } from '@jini-ai/ui/mcp-ui/secret-card';
import { buildOutcomeSurface } from '@jini-ai/ui/mcp-ui/surfaces';
import { askThenReport } from '@jini-ai/daemon/surface-exchanges';
import { CREDENTIAL_SAVE_TOOL_ID } from '../../contracts/headless/index.js';
import { abortGuardedCredentialRepo } from '@jini-ai/integrations/vendor-credentials/abort-guarded-repo';
import { findPluginCredentialCard } from '@jini-ai/agent-plugins/connect';
import { applyPluginCredentialCard } from '../../contracts/core/plugin-credential-card.js';
import { assertCredentialFreeField } from '../../contracts/core/credential-token.js';
import { credentialText, formatCredentialHint, translateCredentialMessage } from '@tovu/contracts/credential-copy';
import { issueCredentialSetup } from '#src/contracts/core/tool-failure-diagnostics';
import { approvalToolHandler } from '../../contracts/core/human-confirm.js';
import { toolApprovalConfirmation } from '@jini-ai/ui/mcp-ui/surfaces';



/** No arguments — parameterless read tool. Matches `agent-tools.ts`'s own `NO_INPUT_SCHEMA` exactly;
 *  declared separately here rather than imported from that sibling file, per this file's own
 *  "no dependency on agent-tools.ts" architectural rule (this file's header). */
const DEPLOYMENTS_READ_PERMISSION = "deployments.read";

const NO_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [],
  properties: {},
} as const;


/** Preview shares execute's fields, but leaves the project name optional and describes read-only inspection. */
const PREVIEW_STATIC_PUBLISH_SCHEMA = {
  ...EXECUTE_STATIC_PUBLISH_SCHEMA,
  required: ["target"],
  properties: {
    ...EXECUTE_STATIC_PUBLISH_SCHEMA.properties,
    projectName: { type: "string", title: "Project name", description: "Use the same project label at preview and execute. Required for authenticated provider resource/domain inspection." },
  },
} as const;


/** `deployment_propose_custom_provider_credential`'s input: the host, plus optional pre-fill hints
 *  named after that host's non-secret credential fields. There is no secret property to fill in; the
 *  handler refuses a secret or undeclared field before any form is raised. */


/** `deployment_generate_bucket_hosting_setup`'s input: the host, plus the non-secret credential
 *  fields its plugin module needs to compose the steps (a bucket and region, for example). */
const GENERATE_BUCKET_HOSTING_SETUP_SCHEMA = {
  type: "object",
  additionalProperties: { type: "string" },
  required: ["target"],
  properties: {
    target: {
      type: "string",
      description:
        "Which host to generate hosting-setup steps for: one of the providerId values deployment_get_static_publish_capabilities lists. Pass that host's non-secret credential fields as top-level strings (for object storage: bucket, region and, when not plain AWS, endpoint).",
    },
  },
} as const;


/**
 * This domain's fixed agent-tool catalog. All five entries are wired — see this file's header for
 * why `deployment_execute_static_publish` (destructive/irreversible) needs no `actorClassRule` despite
 * that, and why `deployment_propose_custom_provider_credential` needs the identical reasoning for its
 * own write.
 *
 * @complexity O(1) — a fixed, statically-defined list.
 */
export const staticPublishAgentToolCatalog: AgentToolDefinition[] = [
  {
    name: "deployment_get_static_publish_status",
    description:
      "Read the progress and final result of a static-site publish job.\n" +
      "Use when: polling a jobId returned by deployment_execute_static_publish (no more often than every 5 seconds), checking an interrupted publish via executionId, or recovering this site's latest publish after a lost or timed-out response before retrying.\n" +
      "Don't use when: checking a local static export build (use deployment_get_export_status instead), checking installed hosts and credentials (use deployment_get_static_publish_capabilities instead), or starting a new publish (use deployment_execute_static_publish instead).\n" +
      "Arguments: jobId (optional non-empty string from deployment_execute_static_publish) or executionId (optional non-empty string from an interrupted tool call); omit both ({}) to look up this site's most recent publish job. Unknown fields are rejected.\n" +
      "Returns: { jobId, requestId?, status ('idle' | 'running' | 'completed' | 'errored'), progress?, startedAtIso, finishedAtIso, target, result?, error?, message } where result contains the mapped publish outcome ({ published, reachable, target, url, status, deploymentId?, basePath? } or { published: false, cancelled: false, code, message }), or { code: 'PUBLISH_JOB_NOT_FOUND', message } if no snapshot is retained. Do not assume a public site's 200 belongs to the new publish without reading this result.\n" +
      "Side effects: None; read-only inspection of the process-local job store (retains the last 20 completed publishes; a server restart clears snapshots, so inspect the hosting dashboard then). Makes no provider API calls.\n" +
      "Fails when: throws ToolInputError for unknown fields or blank/non-string jobId or executionId, denies access when lacking deployments.read permission, returns { code: 'PUBLISH_JOB_NOT_FOUND' } when no retained job exists, or reports job failure codes INVALID_CONFIG, NO_CREDENTIALS_CONFIGURED, EXPORT_FAILED, or PROVIDER_ERROR inside result.\n" +
      'Keywords: publish status, deploy progress, check publish job. Example requests: "Did my website finish publishing?"; "Check if the site deployment succeeded or failed".',
    sideEffects: "none",
    authorization: { permission: DEPLOYMENTS_READ_PERMISSION },
    inputSchema: { type: "object", additionalProperties: false, properties: { jobId: { type: "string", minLength: 1 }, executionId: { type: "string", minLength: 1 } } },
  },
  {
    name: "deployment_preview_static_publish",
    description:
      "Preview publishing the current site to a static host without uploading, provisioning, or changing remote state.\n" +
      "Use when: checking publish readiness, validating target config fields, computing the export base path, or inspecting resource collisions and current domain records/bindings/routes before telling the user what a publish would do or calling deployment_execute_static_publish.\n" +
      "Don't use when: actually publishing the site (use deployment_execute_static_publish instead), listing installed hosts, credentials, or accountLabel first (use deployment_get_static_publish_capabilities instead), or diagnosing dropped pages/assets/forms in a static export (use deployment_diagnose_static_export instead).\n" +
      "Arguments: target (required providerId from deployment_get_static_publish_capabilities), optional projectName (required for hosts with authenticatedPreview; use the same value at execute), optional credentialId (saved connection id), plus the chosen host's configFields as top-level strings (never pass basePath; it is computed from the host and config). For any account/owner/user/org field, call deployment_get_static_publish_capabilities first: use the requested account or default to accountLabel when present; if accountLabel is null and no account was supplied, say plainly the account is unknown and ask the user directly without offering any illustrative example, placeholder, or 'e.g. <name>'.\n" +
      "Returns: { target, valid, validationError?, basePath, credentialsConfigured, credentialGuidance?, providerInspection? } where providerInspection details exact hosting/domain changes and per-hostname states (inventoryStatus 'unknown' refuses domain changes).\n" +
      "Side effects: None on local or remote state; never exports, uploads, or provisions. Hosts with authenticatedPreview resolve the selected credential server-side for read-only provider API GETs; secrets never reach the caller.\n" +
      "Fails when: throws ToolInputError if target is missing or not a loaded host, an undeclared or non-string config field is passed, or credentialId is blank/invalid; denies access when lacking deployments.read permission; returns valid: false with validationError on bad host config or credentialsConfigured: false with credentialGuidance when no credential is configured.\n" +
      'Keywords: preview publish, dry run deploy, check hosting changes. Example requests: "Check what will change before I publish my site"; "Do a dry run of publishing my website without going live".',
    sideEffects: "none",
    authorization: { permission: DEPLOYMENTS_READ_PERMISSION },
    inputExample: { target: "cloudflare-pages", projectName: "studio-preview" },
    inputSchema: PREVIEW_STATIC_PUBLISH_SCHEMA,
  },
  {
    name: "deployment_get_static_publish_capabilities",
    description:
      "Report live static-publish readiness, installed hosting plugins, safe credential summaries, and last publish details for this site.\n" +
      "Use when: asked whether the site can publish and where, before calling deployment_preview_static_publish or deployment_execute_static_publish, when looking up a host's configFields or verified accountLabel, or when reusing lastPublish to publish again the same way.\n" +
      "Don't use when: previewing a specific target's config or domain changes (use deployment_preview_static_publish instead), checking an active publish job (use deployment_get_static_publish_status instead), or saving a new hosting key (use credential_copy_from_project on local installs or credential_save with kind 'publish-host' instead).\n" +
      "Arguments: Takes no arguments; pass an empty object {}. Never ask the user to paste an API token or secret into chat (use credential_copy_from_project first on local installs, or credential_save with kind 'publish-host', or Admin → Deployment → Static Site → Publish).\n" +
      "Returns: { executionMode ('self-hosted-cli' | 'hosted-api-only'), providers: [{ providerId, label, pluginId, enabled, executable, defaultForNewDestination?, authenticatedPreview?, configFields?, ready, credentialConfigured, credentialOrigin ('saved' | 'environment' | null), verified ('valid' | 'invalid' | 'unreachable' | null), verifiedAt, accountLabel, lastPublish, savedCredentials, guidance? }], refusals, credentialSetup? }. Notes: ready is true only when a credential is configured and cached verified is 'valid'; credentialOrigin 'environment' with verified null is still publishable without calling credential_save unless a publish with it fails. credentialConfigured true with accountLabel null means a key exists but its account identity is unknown (do not guess or offer an example/'e.g. <name>'—ask plainly). verified 'unreachable' is a cached network error, not a bad key (unlike 'invalid'). Prefer defaultForNewDestination for a new destination and retain lastPublish target/config/projectName for republishing. savedCredentials carry only safe tokenHint/tokenTail and worksFor compatibility IDs (never raw secrets); disabled hosts have enabled: false and executable: false.\n" +
      "Side effects: None; read-only check of installed plugins, cached verification state, publish history, and server-side safe key hints. Makes no live provider verification calls and exposes no secrets.\n" +
      "Fails when: throws ToolInputError if any unexpected input field is passed; denies access when lacking deployments.read permission; disabled or unloadable plugins are reported in providers (executable: false) and refusals rather than failing the call.\n" +
      'Keywords: publish readiness, hosting providers, connected hosts. Example requests: "Can I publish my website yet and where can it go?"; "Which hosting providers are set up for this site?".',
    sideEffects: "none",
    authorization: { permission: DEPLOYMENTS_READ_PERMISSION },
    inputSchema: NO_INPUT_SCHEMA,
  },
  {
    name: "deployment_execute_static_publish",
    description:
      "Start a confirmed background static-site publish to a configured hosting provider and return a jobId to track it.\n" +
      "Use when: the user asks to publish or deploy the site live to a host listed by deployment_get_static_publish_capabilities after checking readiness and previewing any config or domain changes.\n" +
      "Don't use when: checking what would happen without publishing (use deployment_preview_static_publish instead), checking progress or recovering a timed-out publish (use deployment_get_static_publish_status instead), or building a local static export without uploading (use deployment_trigger_export instead).\n" +
      "Arguments: target (required providerId from deployment_get_static_publish_capabilities), projectName (required 1-200 char label), optional credentialId (saved connection id), plus the host's declared configFields as top-level strings (such as customDomain and zoneId when declared by the host). Undeclared fields, secrets, and model-supplied confirmation flags are refused.\n" +
      "Returns: { published: false, accepted: true, jobId, status, progress, message } once confirmed and started — a running job is NOT a completed publish; poll deployment_get_static_publish_status with jobId every 5 seconds (or with {} if this call timed out) until settled ({ published: true, reachable: true|false, target, url, status, deploymentId?, basePath? }; report reachable: false honestly as uploaded but awaiting public reachability). Never exposes tokens or raw provider responses.\n" +
      "Side effects: Raises a human confirmation card (including fresh domain-change inspection and stale-state verification when customDomain is set), then exports the site, uploads static files to the public hosting provider, applies approved domain changes, and records publish history.\n" +
      "Fails when: throws ToolInputError for missing/unknown target, missing projectName, invalid/undeclared fields, invalid credentialId, missing confirmation channel, or domain-gateway errors DOMAIN_APPROVAL_UNAVAILABLE, DOMAIN_INVENTORY_UNKNOWN, DOMAIN_PLAN_STALE, DOMAIN_APPROVAL_EXPIRED, DOMAIN_APPROVAL_ALREADY_USED, DOMAIN_APPROVAL_FORBIDDEN, or ALREADY_RUNNING; denies access when lacking deployments.publish; returns { published: false, cancelled: false, reason: 'no-credential' }, { published: false, cancelled: false, code: 'ALREADY_RUNNING', jobId }, consent refusals (such as CONSENT_UNAVAILABLE), { published: false, cancelled: true } on user cancel, or job failure codes INVALID_CONFIG, NO_CREDENTIALS_CONFIGURED, EXPORT_FAILED, or PROVIDER_ERROR via deployment_get_static_publish_status.\n" +
      'Keywords: publish website, deploy static site, push site live. Example requests: "Publish my website to Cloudflare Pages"; "Deploy the latest changes so my site is live".',
    // Genuinely destructive in the sense that matters for this domain (sends content to the public
    // internet with a write-scoped external credential) — classified accordingly, and cross-checked
    // against `staticPublishDerivedRisk` below at build time (`assertToolIsWirable`) so this
    // declaration cannot quietly soften itself. Deliberately carries NO `actorClassRule` — see this
    // file's header for why the MCP-UI held-open exchange gate needs none.
    sideEffects: "mutates-durable-state",
    authorization: { permission: "deployments.publish" },
    inputSchema: EXECUTE_STATIC_PUBLISH_SCHEMA,
  },

  {
    name: "deployment_generate_bucket_hosting_setup",
    description:
      "Generate console setup instructions and policy JSON needed to make a storage-bucket host publicly reachable.\n" +
      "Use when: a bucket-based static host (such as s3-compatible) needs manual provider-console configuration (e.g. public-read bucket policy or static website hosting) before or after publishing so the uploaded site can be loaded publicly.\n" +
      "Don't use when: listing available hosting providers and their providerIds (use deployment_get_static_publish_capabilities instead), validating publish config (use deployment_preview_static_publish instead), uploading the site (use deployment_execute_static_publish instead), or saving credentials (use credential_save with kind 'publish-host' instead).\n" +
      "Arguments: target (required providerId from deployment_get_static_publish_capabilities) plus that host's non-secret credential fields as top-level strings (for object storage: bucket, region, and endpoint when not plain AWS). Secret fields are refused.\n" +
      "Returns: Host-specific setup instructions including steps (relay as prose), optional consoleJson with real names substituted in (relay as copyable code blocks), and optional warning (relay verbatim, as it may note a different console login is required than the saved credential).\n" +
      "Side effects: None; pure read that writes nothing, calls no provider API, needs no saved credential, and never applies settings in the user's provider console.\n" +
      "Fails when: throws ToolInputError if target is missing or unknown, the host has no hosting-setup steps, an undeclared or secret credential field (or credential-like value) is passed, or the host's setup generator rejects invalid/missing fields; denies access when lacking deployments.read permission.\n" +
      'Keywords: bucket hosting setup, public bucket policy, storage console steps. Example requests: "Give me the steps to make my S3 bucket publicly viewable"; "How do I configure public website access for my cloud storage bucket?".',
    sideEffects: "none",
    authorization: { permission: DEPLOYMENTS_READ_PERMISSION },
    inputExample: { target: "s3-compatible", bucket: "studio-public", region: "us-east-1" },
    inputSchema: GENERATE_BUCKET_HOSTING_SETUP_SCHEMA,
  },
];

/**
 * Adapts the shared approval handler to the publish port, whose `describe` step declares the
 * execution options as a second parameter; the shared handler describes from `{ ctx, prepared }`
 * alone, so the step receives empty options (every `ToolExecutionOptions` field is optional).
 */
const publishApprovalToolHandler: JiniStaticPublishToolDeps['approvalToolHandler'] = (steps, optional) =>
  approvalToolHandler({ ...steps, describe: (required) => steps.describe(required, {}) }, optional);

export const publishToolPorts = {
  catalog: staticPublishAgentToolCatalog, staticPublishPorts, credentialStorePorts,
  credentialSourceStorePorts: { describeCredential, hasDefaultForPublish, resolveForPublish, resolveDefaultForPublish },
  verificationPorts, requireToolPermission, resolveOperatorLocale, gatewayPlan, gatewayConfirm, gatewayExecute,
  resolveActorClassIdentity, planHashOf, checkToolPublishConsent, defineSecretCardTool, buildOutcomeSurface, askThenReport,
  secretCardOptions: { uriHost: 'tovu', text: { noEmitter: "deployment_propose_custom_provider_credential: this execution context has no interactive confirmation channel " +
    "(no emitSurface), so a credential form cannot be shown here. Nothing was saved." } },
  uriHost: 'tovu', publishOutcomeApp: { appName: 'tovu-deployment-execute-static-publish-outcome', appVersion: '1' },
  credentialFormApp: { appName: 'tovu-deployment-propose-custom-provider-credential', appVersion: '1' },
  credentialRowLabel: 'default', credentialSaveToolId: CREDENTIAL_SAVE_TOOL_ID, abortGuardedCredentialRepo,
  findPluginCredentialCard, applyPluginCredentialCard, assertCredentialFreeField, credentialText, formatCredentialHint,
  translateCredentialMessage, issueCredentialSetup, toolApprovalConfirmation, approvalToolHandler: publishApprovalToolHandler,
};

export function buildPublishHostCredentialHandler(required: { deps: StaticPublishToolDeps; surfaces: AssistantSurfaceDeps }, _optional = {}) {
  return credentialWithPorts({ ...required, deps: { ...required.deps, ...publishToolPorts, get env() { return process.env; } } });
}
export function buildStaticPublishRegistrations(deps: StaticPublishToolDeps, surfaces: AssistantSurfaceDeps) {
  return buildWithPorts({ ...deps, ...publishToolPorts, get env() { return process.env; } }, surfaces);
}
export function contributeStaticPublishTools(): ToolContributor<StaticPublishToolDeps, AssistantSurfaceDeps> {
  return { domain: 'static-publish', build: buildStaticPublishRegistrations, risk: staticPublishDerivedRisk };
}
