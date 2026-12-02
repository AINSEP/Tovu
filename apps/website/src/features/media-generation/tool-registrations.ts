import { MEDIA_CREDENTIAL_BINDINGS } from "#src/features/media/provider-credential-bindings";
import { UPLOAD_CAPS } from "@tovu/contracts/upload-limits";
import { bindMediaGenerationTools } from "@jini-ai/cms/media/site-generation/tool-registrations";
import type { TransformDefinitionRepoPort } from "@jini-ai/cms/media";
import { uploadMedia } from "@jini-ai/cms/media";
import { getMediaProviderCredentials, resolveMediaProviderCredential } from "@jini-ai/cms/media/site/provider-credential-store";
import { resolveProviderCredentialsFromEnv, type MediaProviderRegistry } from "@jini-ai/integrations/media-providers";
import { IMAGE_MODEL_IDS, imageModelIdsFrom } from "@jini-ai/integrations/media-providers/catalog";
import { MEDIA_PROVIDER_ALIASES, MEDIA_PROVIDER_ENV_VARS, defaultGenerateMedia, buildNoCredentialError } from "./host-media-providers.js";
import { issueCredentialSetup } from "#src/contracts/core/tool-failure-diagnostics";

// The package supplies the shared bag. The host keeps its required registry and its broader
// generation seam; createHash belongs to composition and was never part of this public host type.
export interface MediaGenerationToolDeps extends Omit<Parameters<typeof buildMediaGenerationRegistrations>[0],
  "createHash" | "mediaProviderRegistry" | "generateMedia"> {
  mediaProviderRegistry: MediaProviderRegistry;
  transformDefinitionRepo: TransformDefinitionRepoPort;
  generateMedia?: typeof defaultGenerateMedia;
  env?: NodeJS.ProcessEnv;
}

export const { buildMediaGenerationRegistrations, contributeMediaGenerationTools } = bindMediaGenerationTools<MediaProviderRegistry>({
  imageModelIds: IMAGE_MODEL_IDS, imageModelIdsFrom, defaultModelId: "gpt-image-2", mediaAssetReadToolId: "content_read.media_asset",
  findModel: ({ registry, id }: { registry: MediaProviderRegistry; id: string }) => registry.findModel({ id }) ?? undefined,
  uploadMedia, uploadCaps: UPLOAD_CAPS, credentialBindings: MEDIA_CREDENTIAL_BINDINGS,
  getMediaProviderCredentials, resolveMediaProviderCredential, resolveProviderCredentialsFromEnv,
  readEnvironment: () => process.env, envVars: MEDIA_PROVIDER_ENV_VARS, aliases: MEDIA_PROVIDER_ALIASES,
  // Keep the picker-first guidance and secure-card payload together in the host that owns them.
  missingCredential: ({ providerId, registry }, _optional = {}) => ({
    generated: false,
    message: `${buildNoCredentialError({ providerId, registry }).message} Call credential_copy_from_project FIRST to choose from Shared Keys or keys saved on other sites; the picker includes 'Enter a new key'. Call credential_save directly only if credential_copy_from_project is unavailable. Never ask the person to create a token before showing the picker. If the picker tool is unavailable, use kind media-provider with credential_save.`,
    credentialSetup: issueCredentialSetup({ setupToolId: "credential_save", prefill: { kind: "media-provider", target: providerId } }, {}),
  }),
  defaultGenerateMedia,
});
