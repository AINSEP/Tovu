/** Tovu's product inputs for the Jini host. The runtime owns algorithms; this binding owns the
 * SDK vocabulary, declarations, admission policy and executable import boundary. */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { ContentEntryDraft } from "@tovu/sdk";
import type { DeclarativeContentTypesPort, PluginTierPolicy, HookRegistry } from "@jini-ai/plugins/host";
import { PluginInstallError } from "@jini-ai/plugins/host/node";
import { PLUGIN_CONTRIBUTION_CAPABILITIES, PLUGIN_MANIFEST_FILENAME } from "@jini-ai/plugins/host";
import { TOVU_SITE_PLUGIN_IDENTITY_READ, TOVU_SITE_PLUGIN_MANIFEST_FILENAMES, TOVU_SITE_PLUGIN_MANIFEST_READ } from "../../contracts/core/site-plugin-vocabulary.js";
import { SHARED_EXTENSION_CAPABILITIES } from "@jini-ai/core/extension-capability-vocabulary";
import { declarativeContentTypes as declaredTypes } from "./declarative-content-types.js";
import type { DeclaredContentTypeDefinitionPlan, DeclaredContentTypeWritePorts, DeclaredContentTypeDefinition } from "@jini-ai/plugins/host";
import * as yauzl from "yauzl";
import { createYauzlAgentPluginArchiveReader, type YauzlPort } from "@jini-ai/agent-plugins/lifecycle/yauzl";
import { createPluginArchiveReader } from "@jini-ai/plugins/host/node/archive-reader";
import { pluginWorkerBinding } from "./worker-binding.js";

/** Product declaration fields/plans remain opaque in Jini and return to the same Tovu owner. */
const declarativeContentTypes: DeclarativeContentTypesPort = {
  validateManifest: declaredTypes.validateManifest,
  parse: declaredTypes.parse,
  plan: ({ ports, workspaceId, decls }) => declaredTypes.plan({ ports: ports as Pick<DeclaredContentTypeWritePorts, "findByKey">, workspaceId, decls: decls as readonly DeclaredContentTypeDefinition[] }),
  apply: ({ ports, workspaceId, pluginId, plan }) => declaredTypes.apply({ ports: ports as DeclaredContentTypeWritePorts, workspaceId, pluginId, plan: plan as DeclaredContentTypeDefinitionPlan }),
};

/** Files a manifest-only package may carry: documentation, data and images — nothing a browser or
 * Node would execute. An allowlist, so a new script-like extension is refused by default (SVG is
 * left out on purpose: it can carry script). */
const DECLARATIVE_DATA_FILE = /(?:^|\/)(?:LICENSE|[^/]+\.(?:json|md|txt|png|jpe?g|gif|webp))$/;

/** Sideloads cannot grant themselves a verified publisher tier: the worker is no security sandbox
 * (it can still import node:fs). Discovery also refuses packages placed directly on disk. */
const tierPolicy: PluginTierPolicy = {
  execution: "worker",
  siteErrors: ({ manifestValue }) => {
    if (typeof manifestValue !== "object" || manifestValue === null || (manifestValue as { tier?: unknown }).tier !== "tier-2") return [];
    return [{ code: "TIER_NOT_ALLOWED", file: PLUGIN_MANIFEST_FILENAME, message: "A site-installed plugin cannot declare tier-2. Tier-2 requires a sandbox. Executable site plugins must declare tier-3." }];
  },
  checkInstall: ({ manifest, files }) => {
    if (manifest.tier === "tier-1") {
      const code = [...files.keys()].filter((key) => !TOVU_SITE_PLUGIN_MANIFEST_FILENAMES.includes(key) && !DECLARATIVE_DATA_FILE.test(key)); // legacy alias
      if (code.length) throw new PluginInstallError("PLUGIN_MANIFEST_INVALID", `A declarative (tier-1) plugin must not ship code: ${code.join(", ")}`);
      return;
    }
    if (!files.has("server/index.mjs")) throw new PluginInstallError("PLUGIN_MANIFEST_INVALID", "server/index.mjs is required.");
    if (manifest.tier !== "tier-3") throw new PluginInstallError("PLUGIN_MANIFEST_INVALID", "Executable site plugins must declare tier-3.");
  },
  // Explicit host allow for local tier-3 packages and trusted compiled-in sources. Tier-2's
  // worker seam is chosen by composition, never this executable importer.
  allowLoad: ({ record, manifest }) => record.source === "built-in" || manifest.tier === "tier-3",
};

/** Product inputs composed once, shared by composition, CLI, and the tier-2 worker. Hashing is the
 * established sha256-prefixed hex format; archives always pass through Jini's bounded policy.
 * The worker imports the SDK and invocation binding directly to keep archive loading out of startup. */
export const pluginHostBinding = {
  pluginSdkBinding: pluginWorkerBinding.pluginSdkBinding,
  capabilityVocabulary: [...SHARED_EXTENSION_CAPABILITIES, ...PLUGIN_CONTRIBUTION_CAPABILITIES],
  declarativeContentTypes,
  coreOwnerName: "Tovu core",
  ...TOVU_SITE_PLUGIN_IDENTITY_READ,
  ...TOVU_SITE_PLUGIN_MANIFEST_READ,
  localInstallDisabledMessage: "Hosted plugin installs require TOVU_PLUGIN_LOCAL_INSTALL=1.",
  tierPolicy,
  archiveReader: createPluginArchiveReader({
    createReader: ({ rejectSpecialUnixEntry }) => createYauzlAgentPluginArchiveReader(
      { yauzl: yauzl as unknown as YauzlPort }, { rejectSpecialUnixEntry },
    ),
  }),
  verifyDigest: async ({ absoluteFilePath }: { absoluteFilePath: string }): Promise<string> =>
    `sha256-${createHash("sha256").update(await readFile(absoluteFilePath)).digest("hex")}`,
  createInvocationCoreDeps: pluginWorkerBinding.createInvocationCoreDeps,
};

/** Product preview callback ABI remains positional; only the Jini registry receives objects. */
export type PluginBeforeSavePreview = (pluginId: string, entry: Readonly<ContentEntryDraft>) => ReturnType<HookRegistry["previewBeforeSave"]>;
