import assert from "node:assert/strict";
import test from "node:test";
import express, { type Request } from "express";
import type { SeoHostBindings } from "#src/features/seo/index";
import { dispatchHttpRequest } from "#src/server/__tests__/helpers/in-process-http";
import { seoForRequest } from "../seo-render-context.js";

function storedBindings(_required: Record<string, never>, _optional = {}): SeoHostBindings {
  // This adapter only copies bindings. Omit unused effect ports so these cases cannot do I/O.
  return Object.freeze({
    renderBaseUrl: "https://stored.example:8443",
    rootSlug: "stored-home",
    shareImageTransform: "social-card",
  }) as SeoHostBindings;
}

test("SEO keeps the stored bindings when a direct handler request has no HTTP authority API", () => {
  const deps = storedBindings({});
  const result = seoForRequest({ req: {} as Request, deps });
  assert.equal(result, deps);
  assert.equal(result.renderBaseUrl, "https://stored.example:8443");
});

for (const [label, host] of [
  ["missing Host", undefined],
  ["empty Host", ""],
  ["Host containing whitespace", "bad host.example"],
  ["Host with an invalid port", "site.example:99999"],
] as const) {
  test(`SEO retains the stored origin for ${label}`, () => {
    const deps = storedBindings({});
    const req: Request = Object.create(express.request, {
      protocol: { value: "https" },
      headers: { value: { host } },
    });
    const result = seoForRequest({ req, deps });
    assert.equal(result, deps);
    assert.equal(result.renderBaseUrl, "https://stored.example:8443");
  });
}

test("SEO uses the serving Host with its port and ignores untrusted forwarded authority", async () => {
  const deps = storedBindings({});
  const app = express();
  app.set("trust proxy", false);
  app.get("/", (req, res) => res.json(seoForRequest({ req, deps })));

  const response = await dispatchHttpRequest({ app, method: "GET", url: "/", headers: {
    host: "public.example:8081",
    "x-forwarded-host": "spoofed.example:9443",
    "x-forwarded-proto": "https",
  } });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), {
    renderBaseUrl: "http://public.example:8081", rootSlug: "stored-home", shareImageTransform: "social-card",
  });
  assert.equal(deps.renderBaseUrl, "https://stored.example:8443");
});

test("SEO honors trusted proxy authority per request without changing the stored bindings", async () => {
  const deps = storedBindings({});
  const app = express();
  app.set("trust proxy", true);
  app.get("/", (req, res) => res.json(seoForRequest({ req, deps })));

  const forwarded = await dispatchHttpRequest({ app, method: "GET", url: "/", headers: {
    host: "internal.example:3000",
    "x-forwarded-host": "public.example:9443, upstream.example",
    "x-forwarded-proto": "https",
  } });
  const direct = await dispatchHttpRequest({ app, method: "GET", url: "/", headers: { host: "other.example:8082" } });
  assert.equal(forwarded.status, 200);
  assert.equal(direct.status, 200);
  assert.deepEqual(JSON.parse(forwarded.body), {
    renderBaseUrl: "https://public.example:9443", rootSlug: "stored-home", shareImageTransform: "social-card",
  });
  assert.deepEqual(JSON.parse(direct.body), {
    renderBaseUrl: "http://other.example:8082", rootSlug: "stored-home", shareImageTransform: "social-card",
  });
  assert.equal(deps.renderBaseUrl, "https://stored.example:8443");
});
