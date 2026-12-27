import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { SpanKind } from "@opentelemetry/api";
import { createTracker } from "@jini-ai/observability/node";
import { createInMemoryOtel } from "#src/platform/observability/__tests__/fixtures/in-memory-otel";
import { createApp, createRouteDeps } from "../../runtime/composition/app.js";
import { startTestServer } from "../helpers/http-test-server.js";

const MAX_HOME_HTML_BYTES = 64 * 1024;

test("the seeded public homepage attributes its work and stays within its HTML budget", async (t) => {
  const { exporter, port } = createInMemoryOtel();
  const deps = createRouteDeps();
  deps.tracker = createTracker({ observability: port });
  const baseUrl = await startTestServer(createApp(deps), t);
  await deps.siteTitleReady;

  const response = await fetch(baseUrl);
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.match(body, /<title>Home<\/title>/);
  const bytes = Buffer.byteLength(body);
  t.diagnostic(`Homepage HTML is ${bytes} bytes`);
  assert.ok(bytes <= MAX_HOME_HTML_BYTES, `Homepage HTML exceeded ${MAX_HOME_HTML_BYTES} bytes`);

  const spans = exporter.getFinishedSpans();
  const request = spans.find(({ kind }) => kind === SpanKind.SERVER);
  assert.ok(request, 'a request was captured');
  const phases = spans.filter(span => span.name.startsWith("public.home."));
  assert.deepEqual(phases.map(({ name }) => name), [
    "public.home.content", "public.home.template", "public.home.response",
  ]);
  for (const span of phases) assert.equal(span.spanContext().traceId, request.spanContext().traceId);
});
