/** @file A real page view produces a stored hit: the served sender, run as a browser would, posts to the composed app. */
import "../../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

import { createLocalAnalyticsSink } from "@jini-ai/analytics/site/jini-adapters";
import { PAGEVIEW_SCRIPT_PATH } from "#src/features/analytics/pageview-client";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";

/** Runs the sender twice in a minimal browser and returns every beacon it queued. */
function runInBrowser({ script }: { script: string }) {
  const sent: { url: string; body: Blob }[] = [];
  const context = vm.createContext({
    window: {},
    Blob,
    URLSearchParams,
    location: { hostname: "example.com", pathname: "/welcome", search: "?utm_source=news&email=a%40example.com" },
    document: { referrer: "https://search.example/" },
    navigator: { doNotTrack: null, sendBeacon: (url: string, body: Blob) => { sent.push({ url, body }); return true; } },
  });
  vm.runInContext(script, context);
  vm.runInContext(script, context);
  return sent;
}

test("pageview sender: one beacon per load, without other query values, recorded by the ingest route", async (t) => {
  const deps = { ...createRouteDeps(), analyticsSink: createLocalAnalyticsSink({}) };
  const baseUrl = await startTestServer(createApp(deps), t);

  const served = await fetch(`${baseUrl}${PAGEVIEW_SCRIPT_PATH}`);
  assert.equal(served.status, 200);
  assert.match(served.headers.get("content-type") ?? "", /javascript/);

  const sent = runInBrowser({ script: await served.text() });
  assert.equal(sent.length, 1);
  const body = await sent[0]!.body.text();
  assert.equal(JSON.parse(body).path, "/welcome?utm_source=news");

  const res = await fetch(`${baseUrl}${sent[0]!.url}`, { method: "POST", headers: { "content-type": sent[0]!.body.type }, body });
  assert.equal(res.status, 204);
  assert.equal(deps.analyticsSink.all().length, 1);
});
