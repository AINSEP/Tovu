import { createHash } from "node:crypto";

interface PublishedPageReader {
  get(url: string, options: { timeout: number; maxRedirects: number; headers: Record<string, string> }): Promise<{
    status(): number;
    headers(): Record<string, string>;
    text(): Promise<string>;
  }>;
}

/** Tovu's live-publish journey records hashes and verdicts, never remote page/error bodies.
 * The caller polls public reads only; this observer cannot trigger or retry a publish. */
export async function readPublishedMarker(
  { request, url, marker, previousMarker }: {
    request: PublishedPageReader; url: string; marker: string; previousMarker?: string;
  }, _optional = {},
) {
  try {
    const response = await request.get(url, {
      timeout: 10_000, maxRedirects: 0, headers: { "cache-control": "no-cache" },
    });
    const body = await response.text();
    const status = response.status();
    const html = /^text\/html(?:\s*;|$)/i.test(response.headers()["content-type"] ?? "");
    const markerPresent = marker.length > 0 && body.includes(marker);
    const previousMarkerAbsent = previousMarker === undefined || !body.includes(previousMarker);
    return { status, markerPresent, previousMarkerAbsent,
      ready: status === 200 && html && markerPresent && previousMarkerAbsent,
      sha256: createHash("sha256").update(body).digest("hex"), bytes: Buffer.byteLength(body), readFailed: false };
  } catch {
    // Provider errors can contain credentials or response text; retain only a failed-read verdict.
    return { status: 0, markerPresent: false, previousMarkerAbsent: false,
      ready: false, sha256: "", bytes: 0, readFailed: true };
  }
}
