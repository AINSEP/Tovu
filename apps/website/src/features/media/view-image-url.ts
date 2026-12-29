import {
  buildMediaViewImageAgentToolCatalog, contributeMediaViewImageTools as contributeLibraryImageTools,
  MEDIA_VIEW_IMAGE_TOOL_ID, VIEW_IMAGE_MAX_EDGE_PX, type MediaViewImageAgentToolCatalogArgs, type MediaViewImageToolDeps,
} from "@jini-ai/cms/media/site/view-image-tool";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { isNonArrayRecord, refuseUnexpectedKeys, requireInputRecord, requireString,
  ToolInputError, type ToolContributor, type ToolRegistration } from "@jini-ai/core";
import type { HttpClientPort } from "#src/platform/http/index";

type ViewImageDeps = MediaViewImageToolDeps & {
  mediaImportHttpClient: HttpClientPort;
  outboundTestOrigins?: readonly string[] | undefined;
  mediaImportEgressRefusalLog?: (line: string) => void;
};

/**
 * The guarded URL fetch, injected by the composition root: it lives in `features/media-import`,
 * which ranks above this feature, so this file names only its shape.
 */
export type MediaUrlPreviewPort = (required: { deps: ViewImageDeps; url: string; signal: AbortSignal }) => Promise<{ bytes: Uint8Array; contentType: string }>;

/** Add the host's guarded URL reader to the existing library tool and its permission. */
export function contributeMediaViewImageTools({ fetchUrlPreview, ...catalog }: MediaViewImageAgentToolCatalogArgs & {
  fetchUrlPreview: MediaUrlPreviewPort;
}, _optional = {}): ToolContributor<ViewImageDeps, unknown> {
  const library = contributeLibraryImageTools(catalog);
  const entry = buildMediaViewImageCatalog(catalog)[0]!;
  return { ...library, build: (deps, surfaces) => library.build(deps, surfaces).map(registration => ({
    ...registration,
    descriptor: { ...registration.descriptor, inputSchema: entry.inputSchema, description: entry.description },
    handler: imageHandler({ deps, fetchUrlPreview, original: registration.handler }),
  })) };
}

/**
 * The library viewer's catalog entry plus this host's URL argument. Registration and discovery both
 * read it, so the published contract cannot differ from the catalog's.
 */
export function buildMediaViewImageCatalog(required: MediaViewImageAgentToolCatalogArgs, _optional = {}) {
  return buildMediaViewImageAgentToolCatalog(required).map(definition => {
    const properties = { value: definition.inputSchema.properties };
    return { ...definition, inputSchema: { ...definition.inputSchema, properties: {
      ...(isNonArrayRecord(properties) ? properties.value : {}),
      url: { type: "string", description: "HTTPS image URL, including a generated or signed URL. Pass it by itself to view the image before importing it." },
    } },
    description: `${definition.description}\nTo inspect an image at an HTTPS URL before importing it, send url by itself. This returns the picture without adding it to the media library.` };
  });
}

function imageHandler({ deps, fetchUrlPreview, original }: {
  deps: ViewImageDeps; fetchUrlPreview: MediaUrlPreviewPort; original: ToolRegistration["handler"];
}, _optional = {}): ToolRegistration["handler"] {
  return async (ctx, options) => {
    const input = requireInputRecord({ input: ctx.input });
    if (!Object.hasOwn(input, "url")) return original(ctx, options);
    refuseUnexpectedKeys({ input, allowed: ["url"] });
    const url = requireString({ input, key: "url" });
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
      principalId: ctx.principal.id, permission: "media.read" }, { entityType: "media" });
    ctx.signal.throwIfAborted();
    const { bytes, contentType } = await fetchUrlPreview({ deps, url, signal: ctx.signal });
    return previewImage({ imageCodec: deps.imageCodec, bytes, contentType });
  };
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
  } catch (error) {
    throw new ToolInputError({ message: `${MEDIA_VIEW_IMAGE_TOOL_ID}: the URL returned ${contentType}, but the image could not be decoded.` }, { cause: error });
  }
}
