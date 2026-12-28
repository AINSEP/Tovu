import {
  buildMediaViewImageAgentToolCatalog, contributeMediaViewImageTools as contributeLibraryImageTools,
  MEDIA_VIEW_IMAGE_TOOL_ID, VIEW_IMAGE_MAX_EDGE_PX, type MediaViewImageAgentToolCatalogArgs, type MediaViewImageToolDeps,
} from "@jini-ai/cms/media/site/view-image-tool";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { isNonArrayRecord, redactSecrets, refuseUnexpectedKeys, requireInputRecord, requireString,
  ToolInputError, type ToolContributor, type ToolRegistration } from "@jini-ai/core";
import { fetchImage, type FetchImageDeps } from "../media-import/fetch-image.js";
import { isImportShapeRejection, withCallerSafeEgressRefusal } from "../media-import/tool-registrations.js";

type ViewImageDeps = MediaViewImageToolDeps & {
  mediaImportHttpClient: FetchImageDeps["httpClient"];
  outboundTestOrigins?: readonly string[] | undefined;
  mediaImportEgressRefusalLog?: (line: string) => void;
};

/** Add the host's guarded URL reader to the existing library tool and its permission. */
export function contributeMediaViewImageTools(required: MediaViewImageAgentToolCatalogArgs, _optional = {}): ToolContributor<ViewImageDeps, unknown> {
  const library = contributeLibraryImageTools(required);
  const [definition] = buildMediaViewImageAgentToolCatalog(required);
  const properties = { value: definition?.inputSchema.properties };
  const inputSchema = { ...definition?.inputSchema, properties: {
    ...(isNonArrayRecord(properties) ? properties.value : {}),
    url: { type: "string", description: "HTTPS image URL, including a generated or signed URL. Pass it by itself to view the image before importing it." },
  } };
  return { ...library, build: (deps, surfaces) => library.build(deps, surfaces).map(registration => ({
    ...registration,
    descriptor: { ...registration.descriptor, inputSchema,
      description: `${registration.descriptor.description}\nTo inspect an image at an HTTPS URL before importing it, send url by itself. This returns the picture without adding it to the media library.`,
    },
    handler: imageHandler({ deps, original: registration.handler }),
  })) };
}

function imageHandler({ deps, original }: { deps: ViewImageDeps; original: ToolRegistration["handler"] }, _optional = {}): ToolRegistration["handler"] {
  return async (ctx, options) => {
    const input = requireInputRecord({ input: ctx.input });
    if (!Object.hasOwn(input, "url")) return original(ctx, options);
    refuseUnexpectedKeys({ input, allowed: ["url"] });
    const url = requireString({ input, key: "url" });
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
      principalId: ctx.principal.id, permission: "media.read" }, { entityType: "media" });
    ctx.signal.throwIfAborted();
    const { bytes, contentType } = await fetchPreviewSource({ deps, url, signal: ctx.signal });
    return previewImage({ imageCodec: deps.imageCodec, bytes, contentType });
  };
}

async function fetchPreviewSource({ deps, url, signal }: { deps: ViewImageDeps; url: string; signal: AbortSignal }, _optional = {}) {
  try {
    return await withCallerSafeEgressRefusal({ log: deps.mediaImportEgressRefusalLog ?? console.warn,
      work: () => fetchImage({ deps: { httpClient: deps.mediaImportHttpClient,
        ...(deps.outboundTestOrigins ? { plainHttpTestOrigins: deps.outboundTestOrigins } : {}) }, url }, { accept: "image/*", signal }),
    }, { toolId: MEDIA_VIEW_IMAGE_TOOL_ID });
  } catch (error) {
    if (!(error instanceof Error) || !isImportShapeRejection({ error })) throw error;
    const exactSecrets = URL.canParse(url) ? [url, new URL(url).href] : [url];
    throw new ToolInputError({ message: `${MEDIA_VIEW_IMAGE_TOOL_ID}: ${redactSecrets({ input: error.message }, { exactSecrets })}` });
  }
}

async function previewImage({ imageCodec, bytes, contentType }: {
  imageCodec: ViewImageDeps["imageCodec"]; bytes: Uint8Array; contentType: string;
}, _optional = {}) {
  // Like the library viewer, pass raster bytes to the vision codec. A remote SVG is not sanitized.
  if (!contentType.startsWith("image/") || contentType === "image/svg+xml") {
    throw new ToolInputError({ message: `${MEDIA_VIEW_IMAGE_TOOL_ID}: this URL returned ${contentType}. Send a still raster image.` });
  }
  try {
    const { bytes: image, width, height } = await imageCodec.encode({ source: bytes, format: "webp", autoOrient: true,
      resize: { width: VIEW_IMAGE_MAX_EDGE_PX, height: VIEW_IMAGE_MAX_EDGE_PX, fit: "inside", withoutEnlargement: true } });
    return { content: [
      { type: "text", text: JSON.stringify({ source: "url", contentType, width, height }) },
      { type: "image", mimeType: "image/webp", data: Buffer.from(image).toString("base64") },
    ] };
  } catch {
    throw new ToolInputError({ message: `${MEDIA_VIEW_IMAGE_TOOL_ID}: the URL returned ${contentType}, but the image could not be decoded.` });
  }
}
