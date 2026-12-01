import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { buildImportFilename, MediaImportValidationError, parseImportUrl } from "@jini-ai/cms/media/import";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { getEventListeners } from "node:events";
import test from "node:test";
import sharp from "sharp";

import type { HttpClientPort, HttpRequest, HttpResponse } from "../../../platform/http/index.js";
import {
  fetchImage,
  IMPORTABLE_CONTENT_TYPES,
  MEDIA_IMPORT_MAX_BYTES,
  MEDIA_IMPORT_TIMEOUT_MS,
  validateImageBytes,
} from "../fetch-image.js";

/**
 * @file `fetch-image.ts` — the security-relevant half of `media_import_from_url`: which URLs are
 * fetched at all, and which bytes are allowed back out of the fetch.
 *
 * Every assertion here is written against the question "what would this still pass under?", because
 * the failure this whole domain exists to prevent is not a thrown error, it is a QUIET success: a
 * media row created over bytes that are truncated, mistyped, or not an image at all. So the happy
 * path is asserted byte-for-byte (`deepStrictEqual` on the actual buffer plus a sha256 match), never
 * as "it returned something"; and every rejection path additionally asserts what did NOT happen —
 * for the pre-network checks, that the `HttpClientPort` was never called at all, which is the only
 * assertion that can tell "rejected before the request" apart from "rejected after making it".
 *
 * The guarded client's own SSRF behavior (DNS resolution, address classification, peer pinning,
 * per-hop redirect re-verification) is NOT retested here — it is covered by
 * `platform/http/__tests__/client.test.ts`, and this module deliberately reimplements none of it.
 * What this file covers is the layer above that boundary.
 */

/**
 * A genuinely real, decodable 16x16 RGB PNG (684 bytes: signature + IHDR + a zlib-deflated IDAT +
 * IEND), not a hand-waved `Buffer.from("fake-png")`. It matters that this is real: its deflated
 * pixel data contains byte sequences that are INVALID UTF-8, so any code path that routed these
 * bytes through `HttpResponse.bodyText` (a lossy `toString("utf8")`) would mangle them into U+FFFD
 * and the byte-for-byte assertions below would fail — which is exactly the regression `bodyBytes`
 * exists to prevent. The test right after the happy path pins that this fixture really does have
 * that property, so the byte-for-byte assertion can never quietly become vacuous.
 */
const REAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAACc0lEQVR4nAXBvUodMBQA4PMIeYKSFxCy1yGruGSq4BQQB6cecBFEiEsFFyOCDlXMoDgINYogDtoDd1ARa1BE4YrmcrUXvYhHr/8/Tb8PAIqAIqEoKBqKgWKhIBQHxUMJUCIUgpKgZCgMBUAUIf5J8anEhxbvRrxZ8YrixYlnL56CeIzigUQrifss7lgwgCxCfkr5ruSrls9GPlrZQnnn5K2XN0E2o7wi2UjyMss6yxqAKkJ9SPWq1JNWLaPYqhtU1041vLoIqhbVGalqUidZHbE6ANBF6Hepn5VuaX1rdNPqBuq60+deV4M+jvqQ9H7Su1lvsa4AmCLMmzSPyrA2TWP+WlNDc+rMsTcHwexFs02mksxmNutsVgFsEfZV2payN9o2jK1ZW0V75Oy+tzvBVqLdILuW7HK2i2znAbAIfJF4p/BaY93gqcUjxD8OtzxSwPWIK4SLCecyzjBOArgi3LN0t8o1tDs37ti6fXRbzv32bi24pegWyM0mN5XdGLsRAF+Ef5L+RvkL7avGH1i/g56cX/P+V/Dz0U+Tn0h+NPth9gMAoYjwKENThZoOxybs2VDBsO7Ckg/zIfyMYZzCSApDOfRz6AOIRcQHGa9UPNPx0MRtGzcwrri44ON0iOMx/qA4mCLm2MuxG4CKoJakhqKqpn1DFUtrSIuOZj1NBBqJNEj0PVFPpi6mToBURLqX6VKlE512Tdq0aRnTnEtTPo2GNBQTUupJ6VtOHZzaAXIR+U7muspHOm+ZvG7zIuYZl8d8Hg65P+Zeyl0pd+T8lXMbABfBLLmm+EBzxfCq5XnkSccjngcC90XuJu5M3J65jfnLf/72ttBVSbpjAAAAAElFTkSuQmCC",
  "base64"
);

/** A real ISO-BMFF `ftyp` header with the `isom` brand — sniffs as `video/mp4`, one of the two video
 *  types this tool imports on the same footing as the five still-image types (2026-09-07: the
 *  storage layer (`uploadMedia`'s `DEFAULT_ALLOWED_MIME_TYPES`) has accepted `video/mp4`/`video/webm`
 *  since 2026-08-24 — this tool's own allowlist was the one gap, not a deliberate narrower policy). */
const MP4_HEADER = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x20]),
  Buffer.from("ftypisom", "ascii"),
  Buffer.from([0x00, 0x00, 0x02, 0x00]),
  Buffer.from("isomiso2avc1mp41", "ascii"),
]);

/** A minimal real EBML/Matroska header — sniffs as `video/webm` (`content-type-sniffer.ts`'s
 *  `EBML_SIGNATURE`, `0x1A 0x45 0xDF 0xA3`, is the only byte sequence `isWebm` checks). */
const WEBM_HEADER = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);

/** `ftyp` headers whose MAJOR brand is `qt  ` / `M4V ` — sniff as `video/quicktime` / `video/x-m4v` (iPhone `.mov`, Apple `.m4v`). */
const ftypHeader = (brand: string): Buffer => Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x14]), Buffer.from(`ftyp${brand}`, "ascii"), Buffer.from([0x00, 0x00, 0x02, 0x00]), Buffer.from(brand, "ascii")]);
const MOV_HEADER = ftypHeader("qt  ");
const M4V_HEADER = ftypHeader("M4V ");

const HTML_BODY = Buffer.from("<!DOCTYPE html>\n<html><head><title>Sign in</title></head><body>nope</body></html>", "utf8");
const SVG_BODY = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "utf8");

/**
 * Scripted `HttpClientPort` double. Records EVERY request it is asked to send — that record is what
 * makes "the check ran before the network" a provable claim rather than an assumption — and returns
 * queued responses in order. Modelled on
 * `custom-credentials/__tests__/credentialed-request.unit.test.ts`'s `FakeHttpClient`, with one
 * deliberate difference: this one's responses carry `bodyBytes`, because a `media-import` consumer
 * that silently accepted a byte-less response would itself be the bug (see the legacy-double test).
 */
class FakeHttpClient implements HttpClientPort {
  readonly calls: HttpRequest[] = [];
  private readonly responses: (HttpResponse | Error)[];
  private cursor = 0;

  constructor(responses: (HttpResponse | Error)[]) {
    this.responses = responses;
  }

  async send(request: HttpRequest): Promise<HttpResponse> {
    this.calls.push(request);
    const next = this.responses[Math.min(this.cursor, this.responses.length - 1)];
    this.cursor += 1;
    if (next instanceof Error) throw next;
    return next;
  }
}

function imageResponse(bytes: Uint8Array, overrides: Partial<HttpResponse> = {}): HttpResponse {
  return {
    status: 200,
    headers: { "content-type": "image/png" },
    bodyText: Buffer.from(bytes).toString("utf8"),
    bodyBytes: bytes,
    bodyTruncated: false,
    ...overrides,
  };
}

const URL_UNDER_TEST = "https://cdn.example.com/generated/fox.png";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(Buffer.from(bytes)).digest("hex");
}

// ---------------------------------------------------------------------------
// 1. The happy path, asserted on the actual bytes
// ---------------------------------------------------------------------------

test("a real PNG round-trips byte-for-byte: the bytes fetchImage returns are the exact bytes the client returned, hash included", async () => {
  const client = new FakeHttpClient([imageResponse(REAL_PNG)]);

  const fetched = await fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST });

  assert.deepStrictEqual(Buffer.from(fetched.bytes), REAL_PNG, "the returned bytes must be identical to the response bytes, not a re-encoding of them");
  assert.equal(fetched.bytes.byteLength, REAL_PNG.byteLength);
  assert.equal(sha256(fetched.bytes), sha256(REAL_PNG), "sha256 must match — this is what dedup and the on-disk blob path are keyed by");
  assert.equal(fetched.contentType, "image/png");
  assert.equal(fetched.url.href, URL_UNDER_TEST);
});

test("the PNG fixture's bytes are NOT recoverable through a UTF-8 round trip — the contrast that justifies bodyBytes existing at all", () => {
  const throughText = Buffer.from(REAL_PNG.toString("utf8"), "utf8");
  assert.notDeepStrictEqual(
    throughText,
    REAL_PNG,
    "if this ever passes, the fixture stopped being a real binary payload and every byte-for-byte assertion in this file became vacuous"
  );
});

test("the outbound request is a bounded GET that asks for images, video and WebVTT captions", async () => {
  const client = new FakeHttpClient([imageResponse(REAL_PNG)]);

  await fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST });

  assert.equal(client.calls.length, 1);
  assert.equal(client.calls[0]!.method, "GET");
  assert.equal(client.calls[0]!.url, URL_UNDER_TEST);
  assert.equal(client.calls[0]!.timeoutMs, MEDIA_IMPORT_TIMEOUT_MS);
  assert.equal(client.calls[0]!.totalDeadlineMs, undefined, "active media transfers have no implicit total deadline");
  assert.equal(client.calls[0]!.body, undefined, "an import must never send a request body");
  assert.deepEqual(client.calls[0]!.headers, { Accept: "image/*, video/*, text/vtt" });
});

// ---------------------------------------------------------------------------
// 2. Truncation — the case that could silently store a corrupt image
// ---------------------------------------------------------------------------

test("a truncated response is REFUSED even though its magic bytes are a perfectly valid PNG signature", async () => {
  const clipped = REAL_PNG.subarray(0, 200);
  assert.deepStrictEqual(
    Buffer.from(clipped.subarray(0, 8)),
    Buffer.from(REAL_PNG.subarray(0, 8)),
    "the clipped fixture must still carry the PNG signature, or this test proves nothing about truncation-before-sniffing"
  );
  const client = new FakeHttpClient([imageResponse(clipped, { bodyTruncated: true, bodyBytesTruncated: true })]);

  await assert.rejects(
    () => fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST }),
    (error: unknown) => {
      assert.ok(error instanceof MediaImportValidationError, `expected MediaImportValidationError, got ${String(error)}`);
      assert.match(error.message, /Nothing was saved/);
      assert.match(error.message, /corrupt file, not a smaller one/);
      return true;
    }
  );
});

test("truncation is checked BEFORE sniffing — a whole, valid PNG flagged truncated is still rejected", () => {
  assert.throws(
    () => validateImageBytes({ source: new URL(URL_UNDER_TEST), bytes: REAL_PNG, bytesTruncated: true }),
    (error: unknown) => {
      assert.ok(error instanceof MediaImportValidationError);
      assert.match((error as Error).message, /import limit/);
      return true;
    }
  );
});

// ---------------------------------------------------------------------------
// 3. The header lies; the bytes decide
// ---------------------------------------------------------------------------

test("Content-Type: image/png over an HTML body is rejected — the served header is never consulted", async () => {
  const client = new FakeHttpClient([imageResponse(HTML_BODY, { headers: { "content-type": "image/png" } })]);

  await assert.rejects(
    () => fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST }),
    (error: unknown) => {
      assert.ok(error instanceof MediaImportValidationError);
      assert.match((error as Error).message, /its actual bytes are 'text\/html'/);
      assert.match((error as Error).message, /the served Content-Type header is deliberately ignored/);
      return true;
    }
  );
});

test("an MP4 served as image/png round-trips byte-for-byte — the header is still ignored, the bytes still decide, and video is now an importable shape", async () => {
  const client = new FakeHttpClient([imageResponse(MP4_HEADER, { headers: { "content-type": "image/png" } })]);

  const fetched = await fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST });

  assert.deepStrictEqual(Buffer.from(fetched.bytes), MP4_HEADER);
  assert.equal(fetched.contentType, "video/mp4");
});

test("a WebM served with no content-type header round-trips byte-for-byte and sniffs as video/webm", async () => {
  const client = new FakeHttpClient([imageResponse(WEBM_HEADER, { headers: {} })]);

  const fetched = await fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST });

  assert.deepStrictEqual(Buffer.from(fetched.bytes), WEBM_HEADER);
  assert.equal(fetched.contentType, "video/webm");
});

for (const [label, header, type] of [[".mov", MOV_HEADER, "video/quicktime"], [".m4v", M4V_HEADER, "video/x-m4v"]] as const) {
  test(`a ${label} (${type}) round-trips byte-for-byte through the URL import allow-list`, async () => {
    const client = new FakeHttpClient([imageResponse(header, { headers: {} })]);

    const fetched = await fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST });

    assert.deepStrictEqual(Buffer.from(fetched.bytes), header);
    assert.equal(fetched.contentType, type);
  });
}

test("an SVG served as image/png is detected for downstream ingest sanitization", async () => {
  const client = new FakeHttpClient([imageResponse(SVG_BODY, { headers: { "content-type": "image/png" } })]);

  const fetched = await fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST });
  assert.equal(fetched.contentType, "image/svg+xml");
  assert.deepEqual(Buffer.from(fetched.bytes), SVG_BODY);
});

test("a '.png.html' double-extension URL is decided by its bytes, not by either extension", async () => {
  const client = new FakeHttpClient([imageResponse(HTML_BODY)]);

  await assert.rejects(() => fetchImage({ deps: { httpClient: client }, url: "https://cdn.example.com/a/photo.png.html" }), /its actual bytes are 'text\/html'/);
});

test("IMPORTABLE_CONTENT_TYPES includes SVG for sanitized ingest alongside raster images, video and WebVTT captions", () => {
  assert.deepEqual(
    [...IMPORTABLE_CONTENT_TYPES].sort(),
    ["image/avif", "image/gif", "image/jpeg", "image/png", "image/svg+xml", "image/webp", "text/vtt", "video/mp4", "video/quicktime", "video/webm", "video/x-m4v"]
  );
});

// ---------------------------------------------------------------------------
// 4. Size and emptiness
// ---------------------------------------------------------------------------

test("a body one byte over MEDIA_IMPORT_MAX_BYTES is rejected", async () => {
  const oversized = Buffer.alloc(MEDIA_IMPORT_MAX_BYTES + 1);
  REAL_PNG.copy(oversized, 0);
  const client = new FakeHttpClient([imageResponse(oversized)]);

  await assert.rejects(
    () => fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST }),
    (error: unknown) => {
      assert.ok(error instanceof MediaImportValidationError);
      assert.match((error as Error).message, new RegExp(`${MEDIA_IMPORT_MAX_BYTES}-byte import limit`));
      return true;
    }
  );
});

test("a body exactly AT the cap is accepted — the boundary is inclusive, so the check is not off by one in the rejecting direction", () => {
  const atCap = Buffer.alloc(MEDIA_IMPORT_MAX_BYTES);
  REAL_PNG.copy(atCap, 0);
  assert.equal(validateImageBytes({ source: new URL(URL_UNDER_TEST), bytes: atCap, bytesTruncated: false }), "image/png");
});

test("an empty body is rejected with its own message, not mistaken for an unknown format", async () => {
  const client = new FakeHttpClient([imageResponse(Buffer.alloc(0))]);

  await assert.rejects(
    () => fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST }),
    (error: unknown) => {
      assert.ok(error instanceof MediaImportValidationError);
      assert.match((error as Error).message, /returned an empty response body/);
      return true;
    }
  );
});

// ---------------------------------------------------------------------------
// 5. Scheme / credentials — rejected BEFORE the network, proven by the call log
// ---------------------------------------------------------------------------

for (const [label, badUrl] of [
  ["plain http", "http://cdn.example.com/fox.png"],
  ["file", "file:///etc/passwd"],
  ["data URI", "data:image/png;base64,iVBORw0KGgo="],
  ["gopher", "gopher://example.com/fox.png"],
] as const) {
  test(`a ${label} URL is rejected and the HTTP client is NEVER called`, async () => {
    const client = new FakeHttpClient([imageResponse(REAL_PNG)]);

    await assert.rejects(
      () => fetchImage({ deps: { httpClient: client }, url: badUrl }),
      (error: unknown) => {
        assert.ok(error instanceof MediaImportValidationError, `expected MediaImportValidationError, got ${String(error)}`);
        assert.match((error as Error).message, /must use https/);
        return true;
      }
    );
    assert.equal(client.calls.length, 0, "the scheme check must run before the request — a call here would mean the server made the request anyway");
  });
}

for (const [label, badUrl] of [
  ["a relative path", "/images/fox.png"],
  ["a bare hostname", "cdn.example.com/fox.png"],
  ["an empty string", ""],
  ["a protocol-relative reference", "//cdn.example.com/fox.png"],
] as const) {
  test(`${label} is rejected as not-an-absolute-URL, and the HTTP client is NEVER called`, async () => {
    const client = new FakeHttpClient([imageResponse(REAL_PNG)]);

    await assert.rejects(
      () => fetchImage({ deps: { httpClient: client }, url: badUrl }),
      (error: unknown) => {
        assert.ok(error instanceof MediaImportValidationError);
        assert.match((error as Error).message, /must be an absolute URL including the scheme/);
        return true;
      }
    );
    assert.equal(client.calls.length, 0);
  });
}

test("a URL embedding credentials is rejected before the network — no token is ever put on the wire", async () => {
  const client = new FakeHttpClient([imageResponse(REAL_PNG)]);

  await assert.rejects(
    () => fetchImage({ deps: { httpClient: client }, url: "https://user:hunter2@cdn.example.com/fox.png" }),
    (error: unknown) => {
      assert.ok(error instanceof MediaImportValidationError);
      assert.match((error as Error).message, /must not embed credentials/);
      return true;
    }
  );
  assert.equal(client.calls.length, 0);
});

test("a password-only URL (no username) is rejected too", () => {
  assert.throws(() => parseImportUrl({ raw: "https://:hunter2@cdn.example.com/fox.png" }), /must not embed credentials/);
});

test("parseImportUrl accepts an ordinary https URL and returns it normalized", () => {
  assert.equal(parseImportUrl({ raw: "https://CDN.Example.com/a/fox.png?sig=abc" }).href, "https://cdn.example.com/a/fox.png?sig=abc");
});

// ---------------------------------------------------------------------------
// 6. Non-2xx
// ---------------------------------------------------------------------------

for (const status of [403, 404] as const) {
  test(`HTTP ${status} is rejected WITH the expired-signed-URL hint, so the model asks for a fresh URL instead of retrying`, async () => {
    const client = new FakeHttpClient([{ status, headers: {}, bodyText: "", bodyBytes: new Uint8Array(0) }]);

    await assert.rejects(
      () => fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST }),
      (error: unknown) => {
        assert.ok(error instanceof MediaImportValidationError);
        assert.match((error as Error).message, new RegExp(`returned HTTP ${status}, not an image`));
        assert.match((error as Error).message, /expire quickly — ask for a fresh URL/);
        return true;
      }
    );
  });
}

test("HTTP 500 is rejected WITHOUT the expiry hint — a broken host is not an expired link", async () => {
  const client = new FakeHttpClient([{ status: 500, headers: {}, bodyText: "boom", bodyBytes: Buffer.from("boom") }]);

  await assert.rejects(
    () => fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST }),
    (error: unknown) => {
      assert.ok(error instanceof MediaImportValidationError);
      assert.match((error as Error).message, /returned HTTP 500, not an image\.$/);
      return true;
    }
  );
});

test("a 3xx that reached this layer (redirects exhausted inside the client) is rejected, not treated as a body", async () => {
  const client = new FakeHttpClient([{ status: 302, headers: { location: "https://elsewhere.example.com/fox.png" }, bodyText: "", bodyBytes: new Uint8Array(0) }]);

  await assert.rejects(() => fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST }), /returned HTTP 302, not an image/);
});

test("a transport-level failure (an EgressPolicy/SSRF refusal) propagates as itself and is NOT relabelled a shape problem", async () => {
  const refusal = new Error("egress to 'metadata.internal' (169.254.169.254) rejected: resolved address is link-local");
  const client = new FakeHttpClient([refusal]);

  const error = await fetchImage({ deps: { httpClient: client }, url: "https://metadata.internal/latest/meta-data/" }).then(
    () => null,
    (e: unknown) => e as Error
  );

  assert.ok(error);
  assert.equal(error, refusal, "the client's own refusal must reach the caller unwrapped");
  assert.ok(!(error instanceof MediaImportValidationError), "an SSRF refusal is not a 'try a different shape' error and must not be reported as one");
});

// ---------------------------------------------------------------------------
// 7. bodyBytes absent — a legacy double must fail loudly, never fall back to bodyText
// ---------------------------------------------------------------------------

test("a client that returns no bodyBytes is REFUSED — the bytes are never reconstructed from the lossy bodyText", async () => {
  const legacy: HttpResponse = { status: 200, headers: { "content-type": "image/png" }, bodyText: REAL_PNG.toString("utf8") };
  const client = new FakeHttpClient([legacy]);

  await assert.rejects(
    () => fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST }),
    (error: unknown) => {
      assert.ok(error instanceof MediaImportValidationError);
      assert.match((error as Error).message, /returned no raw bytes/);
      assert.match((error as Error).message, /refusing to reconstruct image data from its lossy text decoding/);
      return true;
    }
  );
});

test("an absent bodyTruncated is simply no signal — it does not trigger the truncation rejection, and it is not read as a positive 'complete'", async () => {
  const noFlag: HttpResponse = { status: 200, headers: {}, bodyText: "", bodyBytes: REAL_PNG };
  const fetched = await fetchImage({ deps: { httpClient: new FakeHttpClient([noFlag]) }, url: URL_UNDER_TEST });
  assert.deepStrictEqual(Buffer.from(fetched.bytes), REAL_PNG);
});

// ---------------------------------------------------------------------------
// 8. Filenames
// ---------------------------------------------------------------------------

test("the extension comes from the SNIFFED type, never from the URL", () => {
  assert.equal(buildImportFilename({ url: new URL("https://cdn.example.com/a/fox.png"), contentType: "image/jpeg" }), "fox.jpg");
  assert.equal(buildImportFilename({ url: new URL("https://cdn.example.com/a/fox.exe"), contentType: "image/png" }), "fox.png");
  assert.equal(buildImportFilename({ url: new URL("https://cdn.example.com/a/fox.png"), contentType: "image/webp" }), "fox.webp");
  assert.equal(buildImportFilename({ url: new URL("https://cdn.example.com/a/fox"), contentType: "image/avif" }), "fox.avif");
  assert.equal(buildImportFilename({ url: new URL("https://cdn.example.com/a/fox.png"), contentType: "image/gif" }), "fox.gif");
  assert.equal(buildImportFilename({ url: new URL("https://cdn.example.com/a/fox.mov"), contentType: "video/mp4" }), "fox.mp4");
  assert.equal(buildImportFilename({ url: new URL("https://cdn.example.com/a/fox"), contentType: "video/webm" }), "fox.webm");
});

test("a path-traversal segment cannot survive into the filename", () => {
  const built = buildImportFilename({ url: new URL("https://cdn.example.com/x/%2e%2e%2f%2e%2e%2fetc%2fpasswd"), contentType: "image/png" });
  assert.ok(!built.includes("/"), `no separators may survive: got '${built}'`);
  assert.ok(!built.includes(".."), `no dot-dot may survive: got '${built}'`);
  assert.ok(built.endsWith(".png"));
});

test("an explicit '../../etc/passwd' override cannot escape either", () => {
  const built = buildImportFilename({ url: new URL("https://cdn.example.com/a/fox.png"), contentType: "image/png" }, { override: "../../etc/passwd" });
  assert.ok(!built.includes("/"));
  assert.ok(!built.includes(".."));
  assert.ok(built.endsWith(".png"));
});

test("control characters are stripped rather than carried into the stored name", () => {
  const built = buildImportFilename({ url: new URL("https://cdn.example.com/a/fox.png"), contentType: "image/png" }, { override: "ev\u0000il\nna\tme" });
  assert.ok(
    [...built].every((character) => character.codePointAt(0)! >= 0x20 && character.codePointAt(0) !== 0x7f),
    `control characters must not survive: got ${JSON.stringify(built)}`
  );
  assert.equal(built, "ev-il-na-me.png");
});

test("a 400-character name is length-bounded", () => {
  const built = buildImportFilename({ url: new URL("https://cdn.example.com/a/fox.png"), contentType: "image/png" }, { override: "a".repeat(400) });
  assert.ok(built.length <= 64, `expected a bounded name, got ${built.length} characters`);
  assert.equal(built, `${"a".repeat(60)}.png`);
});

test("the filename override wins for the STEM but never for the extension", () => {
  assert.equal(buildImportFilename({ url: new URL("https://cdn.example.com/a/8f3ac91b0e.png"), contentType: "image/png" }, { override: "red fox in snow.jpeg" }), "red-fox-in-snow.png");
});

test("a URL with no usable last segment still produces a real name", () => {
  assert.equal(buildImportFilename({ url: new URL("https://cdn.example.com/"), contentType: "image/png" }), "imported-image.png");
  assert.equal(buildImportFilename({ url: new URL("https://cdn.example.com/a/---"), contentType: "image/png" }), "imported-image.png");
});

test("a percent-encoded human name decodes before sanitizing", () => {
  assert.equal(buildImportFilename({ url: new URL("https://cdn.example.com/a/red%20fox%20dawn.png"), contentType: "image/png" }), "red-fox-dawn.png");
});

// ---------------------------------------------------------------------------
// 9. MI-01 — a complete image must not be rejected because its TEXT half was clipped
//
// `fetchImage` reads `bodyBytes` and never `bodyText`, so text truncation says nothing about
// whether the image it is about to store is whole. The response shapes below are exactly what
// `platform/http`'s `capResponse` now emits (pinned on that side by
// `platform/http/__tests__/body-bytes.test.ts`) — this file's job is that this consumer reads the
// byte half's flag and only the byte half's flag.
// ---------------------------------------------------------------------------

test("an image whose BYTES are complete is imported even though the response's lossy text half was clipped — the false 'exceeds the import limit' rejection", async () => {
  // A 7-10 MiB PNG against MEDIA_IMPORT_EGRESS_POLICY's 12 MiB cap, in miniature: compressed image
  // data decodes ~1.8x larger through UTF-8, so the text half trips a cap the bytes never reach.
  const client = new FakeHttpClient([imageResponse(REAL_PNG, { bodyTruncated: true, bodyBytesTruncated: false })]);

  const fetched = await fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST });

  assert.deepStrictEqual(Buffer.from(fetched.bytes), REAL_PNG, "the whole image was there and must be imported whole");
  assert.equal(sha256(fetched.bytes), sha256(REAL_PNG), "and byte-identical — not a text round trip that happened to succeed");
  assert.equal(fetched.contentType, "image/png");
});

test("bodyBytesTruncated:true is still refused with the exact import-limit message, even when the text half reports itself whole", async () => {
  const clipped = REAL_PNG.subarray(0, 200);
  const client = new FakeHttpClient([imageResponse(clipped, { bodyTruncated: false, bodyBytesTruncated: true })]);

  await assert.rejects(
    () => fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST }),
    (error: unknown) => {
      assert.ok(error instanceof MediaImportValidationError, `expected MediaImportValidationError, got ${String(error)}`);
      assert.equal(
        (error as Error).message,
        `the image at '${URL_UNDER_TEST}' exceeds the ${MEDIA_IMPORT_MAX_BYTES}-byte import limit. Nothing was saved — a partially downloaded image would be a corrupt file, not a smaller one.`
      );
      return true;
    }
  );
  assert.equal(client.calls.length, 1, "the rejection is about the response, so the request itself still happened exactly once");
});

test("validateImageBytes' third argument is the BYTE half's verdict — a whole PNG flagged there is still rejected", () => {
  assert.throws(
    () => validateImageBytes({ source: new URL(URL_UNDER_TEST), bytes: REAL_PNG, bytesTruncated: true }),
    (error: unknown) => {
      assert.ok(error instanceof MediaImportValidationError);
      assert.match((error as Error).message, /corrupt file, not a smaller one/);
      return true;
    }
  );
  assert.equal(validateImageBytes({ source: new URL(URL_UNDER_TEST), bytes: REAL_PNG, bytesTruncated: false }), "image/png", "and a whole PNG NOT flagged there sniffs normally");
});

// ---------------------------------------------------------------------------
// 10. MI-02 — the URL recorded is where the bytes came from, not where they were asked for
// ---------------------------------------------------------------------------

test("after a redirect the recorded URL is the hop that served the bytes, not the URL the assistant supplied", async () => {
  const finalUrl = "https://files.example.net/signed/abc123.png";
  const client = new FakeHttpClient([imageResponse(REAL_PNG, { finalUrl })]);

  const fetched = await fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST });

  assert.equal(fetched.url.href, finalUrl, "provenance is the point of this field");
  assert.equal(client.calls[0]!.url, URL_UNDER_TEST, "the request still goes to what was asked for — only the RECORD changes");
  assert.equal(buildImportFilename({ url: fetched.url, contentType: fetched.contentType }), "abc123.png", "and the default filename follows the bytes, not the request");
});

test("an absent finalUrl falls back to the requested URL — a client that does not report the final hop must not blank the provenance", async () => {
  const noFinalUrl: HttpResponse = { status: 200, headers: {}, bodyText: "", bodyBytes: REAL_PNG };

  const fetched = await fetchImage({ deps: { httpClient: new FakeHttpClient([noFinalUrl]) }, url: URL_UNDER_TEST });

  assert.equal(fetched.url.href, URL_UNDER_TEST);
});

test("a finalUrl that does not parse is ignored rather than crashing an otherwise-good import", async () => {
  const client = new FakeHttpClient([imageResponse(REAL_PNG, { finalUrl: "not a url at all" })]);

  const fetched = await fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST });

  assert.equal(fetched.url.href, URL_UNDER_TEST, "falling back beats throwing: the bytes are fine, only the label was unusable");
  assert.deepStrictEqual(Buffer.from(fetched.bytes), REAL_PNG);
});

for (const [format, contentType] of [["jpeg", "image/jpeg"], ["gif", "image/gif"], ["webp", "image/webp"], ["avif", "image/avif"]] as const) {
  test(`fetchImage accepts real ${contentType} bytes independently of the served type`, async () => {
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).toFormat(format).toBuffer();
    const client = new FakeHttpClient([imageResponse(bytes)]);
    const result = await fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST });
    assert.equal(client.calls.length, 1);
    assert.equal(result.contentType, contentType);
    assert.deepEqual(Buffer.from(result.bytes), bytes);
  });
}

test("parseable HTTP finalUrl is kept as provenance for already-fetched bytes", async () => {
  const finalUrl = "http://cdn.example.net/actual-hop.png";
  const client = new FakeHttpClient([imageResponse(REAL_PNG, { finalUrl })]);
  const result = await fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST });
  assert.equal(result.url.href, finalUrl);
  assert.deepEqual(Buffer.from(result.bytes), REAL_PNG);
  assert.equal(client.calls.length, 1);
  assert.equal(client.calls[0].url, URL_UNDER_TEST);
});

// ---------------------------------------------------------------------------
// Harness-only plain-http origins (site-import journey fixture site)
// ---------------------------------------------------------------------------

const FIXTURE_ORIGIN = "http://127.0.0.1:41234";

test("a harness-listed origin is imported over plain http: the real http URL is sent and recorded", async () => {
  const client = new FakeHttpClient([imageResponse(REAL_PNG)]);
  const fetched = await fetchImage({ deps: { httpClient: client, plainHttpTestOrigins: [FIXTURE_ORIGIN] }, url: `${FIXTURE_ORIGIN}/media/hero.png?v=1` });
  assert.deepEqual(client.calls.map((call) => call.url), [`${FIXTURE_ORIGIN}/media/hero.png?v=1`]);
  assert.equal(fetched.url.href, `${FIXTURE_ORIGIN}/media/hero.png?v=1`);
  assert.equal(fetched.contentType, "image/png");
});

test("plain http stays refused before the network for any origin the harness did not list, and with no list at all", async () => {
  for (const [url, origins] of [
    ["http://127.0.0.1:41235/a.png", [FIXTURE_ORIGIN]],
    ["http://cdn.example.com/a.png", [FIXTURE_ORIGIN]],
    [`${FIXTURE_ORIGIN}/a.png`, undefined],
    [`${FIXTURE_ORIGIN}/a.png`, []],
  ] as const) {
    const client = new FakeHttpClient([imageResponse(REAL_PNG)]);
    await assert.rejects(fetchImage({ deps: { httpClient: client, plainHttpTestOrigins: origins }, url }), MediaImportValidationError, url);
    assert.equal(client.calls.length, 0, url);
  }
});

test("a listed origin still gets every byte check: HTML served as an image is refused", async () => {
  const client = new FakeHttpClient([imageResponse(HTML_BODY)]);
  await assert.rejects(fetchImage({ deps: { httpClient: client, plainHttpTestOrigins: [FIXTURE_ORIGIN] }, url: `${FIXTURE_ORIGIN}/a.png` }), MediaImportValidationError);
});

test("an empty harness allowlist never permits plain HTTP", async () => {
  const client = new FakeHttpClient([imageResponse(REAL_PNG)]);
  await assert.rejects(fetchImage({ deps: { httpClient: client, plainHttpTestOrigins: [] }, url: `${FIXTURE_ORIGIN}/a.png` }), /must use https/);
  assert.deepEqual(client.calls, []);
});

test("a harness allowlist leaves malformed URLs subject to the absolute URL refusal", async () => {
  const client = new FakeHttpClient([imageResponse(REAL_PNG)]);
  await assert.rejects(fetchImage({ deps: { httpClient: client, plainHttpTestOrigins: [FIXTURE_ORIGIN] }, url: "not a URL" }), /must be an absolute URL/);
  assert.deepEqual(client.calls, []);
});

test("a harness allowlist leaves HTTPS requests and provenance unchanged", async () => {
  const client = new FakeHttpClient([imageResponse(REAL_PNG)]);
  const fetched = await fetchImage({ deps: { httpClient: client, plainHttpTestOrigins: [FIXTURE_ORIGIN] }, url: URL_UNDER_TEST });
  assert.equal(client.calls[0].url, URL_UNDER_TEST);
  assert.equal(fetched.url.href, URL_UNDER_TEST);
  assert.deepEqual(fetched.bytes, REAL_PNG);
});

for (const finalUrl of ["https://cdn.example.com/redirected.png", "https://127.0.0.1:41235/redirected.png"]) {
  test(`an HTTP fixture import preserves the distinct final origin ${finalUrl}`, async () => {
    const client = new FakeHttpClient([imageResponse(REAL_PNG, { finalUrl })]);
    const fetched = await fetchImage({ deps: { httpClient: client, plainHttpTestOrigins: [FIXTURE_ORIGIN] }, url: `${FIXTURE_ORIGIN}/a.png` });
    assert.equal(client.calls[0].url, `${FIXTURE_ORIGIN}/a.png`);
    assert.equal(fetched.url.href, finalUrl);
    assert.deepEqual(fetched.bytes, REAL_PNG);
  });
}

test("a caller's import policy and Accept header govern the same guarded transport", async () => {
  const bytes = Buffer.from("font fixture");
  const client = new FakeHttpClient([imageResponse(bytes)]);
  const policy = {
    maxBytes: bytes.length,
    allowedContentTypes: new Set(["font/woff2"]),
    sniffer: { sniff: ({ bytes: received }: { bytes: Uint8Array }) => {
      assert.deepEqual(received, bytes);
      return "font/woff2";
    } },
  };
  const fetched = await fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST }, { policy, accept: "font/woff2" });
  assert.equal(fetched.contentType, "font/woff2");
  assert.deepEqual(fetched.bytes, bytes);
  assert.deepEqual(client.calls[0].headers, { Accept: "font/woff2" });
  assert.equal(client.calls[0].maxResponseBytes, undefined, "the host transport retains its independent backstop");
  await assert.rejects(fetchImage({ deps: { httpClient: client }, url: URL_UNDER_TEST }, { policy: { ...policy, maxBytes: bytes.length - 1 } }), /exceeds the 11-byte import limit/);
});

test("a successful import forwards the caller's exact abort signal to the guarded GET", async () => {
  const controller = new AbortController();
  const calls: HttpRequest[] = [];
  const httpClient: HttpClientPort = { send: async request => {
    calls.push(request);
    assert.equal(request.signal, controller.signal);
    assert.equal(request.method, "GET");
    assert.equal(request.url, URL_UNDER_TEST);
    assert.deepEqual(request.headers, { Accept: "image/*, video/*, text/vtt" });
    return imageResponse(REAL_PNG);
  } };

  const result = await fetchImage({ deps: { httpClient }, url: URL_UNDER_TEST }, { signal: controller.signal });

  assert.equal(calls.length, 1);
  assert.deepEqual(result.bytes, REAL_PNG);
  assert.equal(result.contentType, "image/png");
  assert.equal(result.url.href, URL_UNDER_TEST);
  assert.deepEqual(getEventListeners(controller.signal, "abort"), []);
});

test("a pre-aborted import preserves the caller signal and the transport's cancellation reason", async () => {
  const controller = new AbortController();
  const reason = new Error("The owner cancelled this import.");
  controller.abort(reason);
  const calls: HttpRequest[] = [];
  const httpClient: HttpClientPort = { send: async request => {
    calls.push(request);
    assert.equal(request.method, "GET");
    assert.equal(request.url, URL_UNDER_TEST);
    assert.equal(request.signal, controller.signal);
    controller.signal.throwIfAborted();
    assert.fail("an aborted transport must not return image bytes");
  } };

  await assert.rejects(fetchImage({ deps: { httpClient }, url: URL_UNDER_TEST }, { signal: controller.signal }),
    error => error === reason);
  assert.equal(calls.length, 1);
  assert.deepEqual(getEventListeners(controller.signal, "abort"), []);
});

test("cancelling an in-flight import reaches its transport and rejects without a second request", { timeout: 10_000 }, async () => {
  const controller = new AbortController();
  const reason = new Error("The owner stopped the download.");
  const calls: HttpRequest[] = [];
  let markStarted: () => void = () => assert.fail("the start gate must be initialized");
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  const httpClient: HttpClientPort = { send: async request => {
    calls.push(request);
    // Release the gate before checking arguments so a failed assertion cannot strand the test.
    markStarted();
    assert.equal(request.method, "GET");
    assert.equal(request.url, URL_UNDER_TEST);
    assert.equal(request.signal, controller.signal);
    assert.equal(controller.signal.aborted, false);
    return new Promise<HttpResponse>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
    });
  } };
  const pending = fetchImage({ deps: { httpClient }, url: URL_UNDER_TEST }, { signal: controller.signal });

  await Promise.race([started, pending]);
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);

  assert.equal(calls.length, 1);
  assert.deepEqual(getEventListeners(controller.signal, "abort"), []);
});

for (const [label, fixtureOrigin, finalUrl, recordedUrl] of [
  ["same origin, new path and query", FIXTURE_ORIGIN,
    "https://127.0.0.1:41234/redirected/hero.png?version=2", `${FIXTURE_ORIGIN}/redirected/hero.png?version=2`],
  ["different port sharing an origin prefix", "http://127.0.0.1:4123",
    "https://127.0.0.1:41234/hero.png", "https://127.0.0.1:41234/hero.png"],
] as const) {
  test(`an HTTP fixture import preserves redirected provenance: ${label}`, async () => {
    const client = new FakeHttpClient([imageResponse(REAL_PNG, { finalUrl })]);

    const result = await fetchImage({ deps: { httpClient: client, plainHttpTestOrigins: [fixtureOrigin] },
      url: `${fixtureOrigin}/original.png` });

    assert.deepEqual(client.calls.map(({ method, url }) => ({ method, url })),
      [{ method: "GET", url: `${fixtureOrigin}/original.png` }]);
    assert.equal(result.url.href, recordedUrl);
    assert.equal(result.contentType, "image/png");
    assert.deepEqual(result.bytes, REAL_PNG);
  });
}
