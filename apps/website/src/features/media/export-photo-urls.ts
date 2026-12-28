import { exportUrlLocations } from "@jini-ai/devops/static-export";
import { findPhoto, latestPhotoTransform, photoRenditionPath } from "./public-urls.js";

/**
 * @file Static-export rewrite of legacy `/m/<key>/original` photo URLs to the public rendition.
 * The media feature owns the photo URL policy; `features/site-export` receives this rewrite as
 * the `rewriteExportPhotoResponse` route-deps port, set by each composition root.
 */

type PhotoDeps = Parameters<typeof findPhoto>[0]["deps"];
const ORIGINAL = /(?<![\w/.:%-])((?:https?:)?\/\/[^/\s"'<>\\()]+)?\/m\/([^/\s"'<>\\()?#]+)\/original(?:\.v\d+\/[^/\s"'<>\\()?#,;]+|\.[a-z0-9]+)?(?=$|[\s"'<>\\()?#,;])(?:\?[^\s"'<>\\()#,;]*)?/gi;

function localKey({ match, origin }: { match: RegExpMatchArray; origin: string }, _optional = {}): string | undefined {
  if (!match[2]) return;
  try {
    if (match[1] && new URL(match[1], origin).origin !== origin) return;
    return decodeURIComponent(match[2]);
  } catch { return; }
}

function replacementPath({ match, origin, path }: { match: RegExpMatchArray; origin: string; path: string }, _optional = {}) {
  const query = new URL(match[0], origin).searchParams;
  query.delete("v");
  return (match[1] ?? "") + path + (query.size ? `&${query}` : "");
}

async function photoPaths({ deps, keys }: { deps: PhotoDeps; keys: Iterable<string> }, _optional = {}) {
  const paths = new Map<string, string>();
  let definition: Awaited<ReturnType<typeof latestPhotoTransform>> | undefined;
  for (const key of keys) {
    const photo = await findPhoto({ deps, key });
    if (!photo) continue;
    definition ??= await latestPhotoTransform({ deps });
    if (!definition) break;
    paths.set(key, photoRenditionPath({ key, sha256: photo.source.sha256, definition }));
  }
  return paths;
}

async function replacementsFor({ matches, deps, origin }: {
  matches: readonly RegExpMatchArray[]; deps: PhotoDeps; origin: string;
}, _optional = {}) {
  const local = matches.flatMap(match => {
    const key = localKey({ match, origin });
    return key === undefined ? [] : [{ match, key }];
  });
  const paths = await photoPaths({ deps, keys: new Set(local.map(({ key }) => key)) });
  const replacements = new Map<string, string>();
  for (const { match, key } of local) {
    const path = paths.get(key);
    if (path) replacements.set(match[0], replacementPath({ match, origin, path }));
  }
  return replacements;
}

export async function rewriteExportPhotoUrls({ body, contentType, deps, origin }: {
  body: string; contentType: string; deps: PhotoDeps; origin: string;
}, _optional = {}): Promise<string> {
  if (!body.toLowerCase().includes("/original")) return body;
  const locations = exportUrlLocations({ body, contentType });
  const matches = locations.flatMap(({ start, end }) => [...body.slice(start, end).matchAll(ORIGINAL)]);
  const replacements = await replacementsFor({ matches, deps, origin });
  if (replacements.size === 0) return body;
  const output: string[] = [];
  let offset = 0;
  for (const { start, end } of locations) {
    output.push(body.slice(offset, start), body.slice(start, end).replace(ORIGINAL, url => replacements.get(url) ?? url));
    offset = end;
  }
  output.push(body.slice(offset));
  return output.join("");
}

/** The exporter crawls the rewritten URLs, so a static server sees the rendition's real extension. */
export async function rewriteExportPhotoResponse({ response, deps, origin }: {
  response: Response; deps: PhotoDeps; origin: string;
}, _optional = {}) {
  const contentType = response.headers.get("content-type") ?? "";
  if (!response.body || !/^(?:text\/(?:html|css|xml|markdown)|application\/(?:[\w.+-]*\+)?(?:json|xml))\b/i.test(contentType)) return response;
  const body = await rewriteExportPhotoUrls({ body: await response.text(), contentType, deps, origin });
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}
