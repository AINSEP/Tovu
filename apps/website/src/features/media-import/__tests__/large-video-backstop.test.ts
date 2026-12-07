import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ClientRequest, IncomingMessage } from "node:http";
import { PassThrough } from "node:stream";
import test from "node:test";
import { FetchHttpTransportAdapter } from "@jini-ai/platform/http/guarded";
import type { HttpRequest } from "@jini-ai/core/primitives";
import { createHttpClient } from "../../../platform/http/client.js";
import { MEDIA_IMPORT_EGRESS_POLICY } from "../../../platform/http/egress-policies.js";
import { fetchImage, MEDIA_IMPORT_MAX_BYTES } from "../fetch-image.js";

/**
 * @file Regression for the 2026-12-07 report "a 78 MB Wix mp4 was refused as over 500 MB": the
 * feature's accept limit (`MEDIA_IMPORT_MAX_BYTES`, the 500 MB video cap) sat ABOVE the guarded
 * transport's own backstop (`MEDIA_IMPORT_EGRESS_POLICY.maxResponseBytes`, 60 MiB), so the transport
 * clipped every larger body, flagged it `bodyBytesTruncated`, and the package then reported the
 * accept limit as the one that fired. These tests run the REAL guarded client and the REAL
 * transport (only the socket is stubbed, as `site-backup/__tests__/import-download-limit.unit.test.ts`
 * does) so the clip is produced by production code, not by a double that already says "complete".
 */

const MIB = 1024 * 1024;

/** ISO base-media `ftyp` box: bytes 4..8 spell `ftyp`, which is all the sniffer reads for an mp4. */
function mp4Chunk(): Buffer {
  const chunk = Buffer.alloc(MIB, 0);
  chunk.writeUInt32BE(32, 0);
  chunk.write("ftypisom", 4, "latin1");
  chunk.write("isomiso2avc1mp41", 16, "latin1");
  return chunk;
}

/** Streams `mebibytes` MiB through the real transport (one 1 MiB MP4-headed chunk, then zero-filled
 * chunks sharing one allocation) and records every request that reaches it. */
function clientServing({ mebibytes }: { mebibytes: number }) {
  const seen: HttpRequest[] = [];
  const head = mp4Chunk();
  const filler = Buffer.alloc(MIB, 0);
  const transport = new FetchHttpTransportAdapter({}, { request: ({ onResponse }) => {
    const request = new EventEmitter() as ClientRequest;
    let stopped = false;
    request.destroy = error => { stopped = true; if (error) request.emit("error", error); return request; };
    request.end = (() => {
      queueMicrotask(() => {
        const response = new PassThrough() as PassThrough & IncomingMessage;
        response.statusCode = 200;
        response.headers = { "content-type": "video/mp4" };
        onResponse(response);
        for (let i = 0; i < mebibytes && !stopped; i++) response.write(i === 0 ? head : filler);
        response.end();
      });
      return request;
    }) as ClientRequest["end"];
    return request;
  } });
  const httpClient = createHttpClient({ policy: MEDIA_IMPORT_EGRESS_POLICY,
    transport: { requestPinned: (request, peer) => { seen.push(request); return transport.requestPinned({ request, peer }); } },
  }, { dns: { resolve: async () => ["93.184.216.34"] } });
  return { httpClient, seen };
}

test("a 70 MiB mp4 (over the old 60 MiB transport backstop, under the 500 MB accept limit) is imported whole", async () => {
  const { httpClient } = clientServing({ mebibytes: 70 });
  const fetched = await fetchImage({ deps: { httpClient }, url: "https://cdn.example.com/wix/clip.mp4" });
  assert.equal(fetched.bytes.byteLength, 70 * MIB, "every byte arrives; a clipped body would be a corrupt video");
  assert.equal(fetched.contentType, "video/mp4");
});

test("the transport backstop is never below the feature's accept limit, so a file the feature allows is never clipped first", () => {
  assert.ok(
    MEDIA_IMPORT_EGRESS_POLICY.maxResponseBytes >= MEDIA_IMPORT_MAX_BYTES,
    `backstop ${MEDIA_IMPORT_EGRESS_POLICY.maxResponseBytes} must be >= accept limit ${MEDIA_IMPORT_MAX_BYTES}`,
  );
  assert.ok(MEDIA_IMPORT_EGRESS_POLICY.maxDecompressedBytes >= MEDIA_IMPORT_MAX_BYTES);
});

test("the download asks for raw bytes only, so a large file is never also decoded into a UTF-8 string", async () => {
  const { httpClient, seen } = clientServing({ mebibytes: 2 });
  await fetchImage({ deps: { httpClient }, url: "https://cdn.example.com/wix/clip.mp4" });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.bodyAs, "bytes");
});
