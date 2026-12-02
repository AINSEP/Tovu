import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import express from "express";
import type { Request, Response } from "express";
import { MEDIA_JSON_UPLOAD_MAX_BYTES } from "@tovu/contracts/upload-limits";

import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { loginAsOwner, startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import {
  isAuthenticatedBodyPath,
  jsonBodyLimitForAuthenticatedRequest,
  LARGE_UPLOAD_JSON_BODY_LIMIT,
  MEDIA_UPLOAD_JSON_BODY_LIMIT,
  AUTHENTICATED_JSON_BODY_LIMIT,
  parseAuthenticatedJsonBody,
  parsePublicJsonBody,
  PUBLIC_JSON_BODY_LIMIT,
  PUBLIC_JSON_BODY_LIMIT_BYTES,
  respondToOversizedBody,
} from "../json-body-parsers.js";

/**
 * @file The app's JSON body limits: unauthenticated routes parse at most a small body, and only an
 * authenticated caller's body is ever parsed at the large admin/upload limits — AFTER the session
 * gate, so an anonymous caller cannot make the server buffer and parse tens of megabytes.
 */

const TOO_LARGE = { error: "Request body is too large.", code: "PAYLOAD_TOO_LARGE" };

function jsonOfSize(bytes: number): string {
  const prefix = '{"pad":"';
  const suffix = '"}';
  return `${prefix}${"a".repeat(bytes - prefix.length - suffix.length)}${suffix}`;
}

async function boot(t: import("node:test").TestContext): Promise<string> {
  return startTestServer(createApp(createRouteDeps()), t);
}

test("a public route rejects a 200 KB JSON body with a JSON 413", async (t) => {
  const baseUrl = await boot(t);
  const res = await fetch(`${baseUrl}/api/members/v1/workspaces/ws/sign-in`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: jsonOfSize(200 * 1024),
  });
  assert.equal(res.status, 413);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  assert.deepEqual(await res.json(), TOO_LARGE);
});

test("an anonymous admin request is refused by the session gate before its body is parsed", async (t) => {
  const baseUrl = await boot(t);
  // Malformed JSON: if anything parsed it before the gate, this would be a body-parser 400.
  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/ws/media`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not json",
  });
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: "unauthenticated", code: "UNAUTHENTICATED" });
});

test("an authenticated media upload still accepts a 20 MB body", async (t) => {
  const baseUrl = await boot(t);
  const cookie = await loginAsOwner(baseUrl);
  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/ws/media`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: jsonOfSize(20 * 1024 * 1024),
  });
  assert.notEqual(res.status, 413);
});

test("an authenticated ordinary admin route accepts 1 MB but rejects 16 MB with a JSON 413", async (t) => {
  const baseUrl = await boot(t);
  const cookie = await loginAsOwner(baseUrl);
  const url = `${baseUrl}/api/admin/v1/workspaces/ws/redirects`;
  const small = await fetch(url, { method: "POST", headers: { "content-type": "application/json", cookie }, body: jsonOfSize(1024 * 1024) });
  assert.notEqual(small.status, 413);
  const big = await fetch(url, { method: "POST", headers: { "content-type": "application/json", cookie }, body: jsonOfSize(16 * 1024 * 1024) });
  assert.equal(big.status, 413);
  assert.deepEqual(await big.json(), TOO_LARGE);
});

test("login stays reachable (parsed at the public limit, ahead of the gate)", async (t) => {
  const baseUrl = await boot(t);
  assert.notEqual(await loginAsOwner(baseUrl), "");
  const oversized = await fetch(`${baseUrl}/api/admin/v1/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" }, body: jsonOfSize(200 * 1024),
  });
  assert.equal(oversized.status, 413);
  assert.deepEqual(await oversized.json(), TOO_LARGE);
});

test("isAuthenticatedBodyPath matches every session-gated prefix on a segment boundary, case-insensitively", () => {
  for (const p of ["/api/admin/v1/x", "/API/Admin/v1/x", "/api/runs", "/api/runs/1/cancel", "/api/assistant/chats/9", "/api/agents/rescan", "/api/tools", "/api/frontend-sessions/s/responses", "/api/attachments"]) {
    assert.equal(isAuthenticatedBodyPath({ path: p }), true, p);
  }
  for (const p of ["/api/admin/v1/auth/login", "/api/admin/v1/auth/boot-session", "/api/adminx", "/api/members/v1/workspaces/w/sign-in", "/forms/a/submit", "/api/site-assistant/chat"]) {
    assert.equal(isAuthenticatedBodyPath({ path: p }), false, p);
  }
});

test("jsonBodyLimitForAuthenticatedRequest gives the safe JSON limit only to media upload and replace; publish-content keeps 75 MB", () => {
  assert.equal(jsonBodyLimitForAuthenticatedRequest({ method: "POST", path: "/api/admin/v1/workspaces/w/media" }), MEDIA_UPLOAD_JSON_BODY_LIMIT);
  assert.equal(jsonBodyLimitForAuthenticatedRequest({ method: "POST", path: "/api/admin/v1/workspaces/w/media/m1/replace" }), MEDIA_UPLOAD_JSON_BODY_LIMIT);
  assert.equal(jsonBodyLimitForAuthenticatedRequest({ method: "PUT", path: "/api/admin/v1/workspaces/w/publish-content/blobs/abc" }), LARGE_UPLOAD_JSON_BODY_LIMIT);
  assert.equal(jsonBodyLimitForAuthenticatedRequest({ method: "POST", path: "/api/admin/v1/workspaces/w/publish-content/bundles" }), LARGE_UPLOAD_JSON_BODY_LIMIT);
  assert.equal(LARGE_UPLOAD_JSON_BODY_LIMIT, "75mb", "only video media routes may exceed the previous limit");
  assert.equal(MEDIA_JSON_UPLOAD_MAX_BYTES, 192 * 1024 * 1024);
  assert.equal(MEDIA_UPLOAD_JSON_BODY_LIMIT, "257mb");
  assert.equal(jsonBodyLimitForAuthenticatedRequest({ method: "PATCH", path: "/api/admin/v1/workspaces/w/media" }), AUTHENTICATED_JSON_BODY_LIMIT);
  assert.equal(jsonBodyLimitForAuthenticatedRequest({ method: "POST", path: "/api/admin/v1/workspaces/w/media/1/extra" }), AUTHENTICATED_JSON_BODY_LIMIT);
  assert.equal(jsonBodyLimitForAuthenticatedRequest({ method: "POST", path: "/api/runs" }), AUTHENTICATED_JSON_BODY_LIMIT);
});

test("jsonBodyLimitForAuthenticatedRequest keeps the public /api/p surface on the small public limit even with a session", () => {
  assert.equal(PUBLIC_JSON_BODY_LIMIT, "128kb");
  assert.equal(jsonBodyLimitForAuthenticatedRequest({ method: "POST", path: "/api/p" }), PUBLIC_JSON_BODY_LIMIT);
  assert.equal(jsonBodyLimitForAuthenticatedRequest({ method: "POST", path: "/API/P/forms/contact" }), PUBLIC_JSON_BODY_LIMIT);
  // Only the /api/p segment is public: a sibling route that merely shares the prefix keeps the session limit.
  assert.equal(jsonBodyLimitForAuthenticatedRequest({ method: "POST", path: "/api/plugins" }), AUTHENTICATED_JSON_BODY_LIMIT);
});

test("a 100 MB body declared to a publish-content route is refused by the parser; to media upload and replace it is not", async () => {
  const declared = 100 * 1024 * 1024;
  for (const [path, tooLarge] of [
    ["/api/admin/v1/workspaces/ws/publish-content/bundles", true],
    ["/api/admin/v1/workspaces/ws/media", false],
    ["/api/admin/v1/workspaces/ws/media/m1/replace", false],
  ] as const) {
    // raw-body compares the declared Content-Length with the limit before buffering, so no 100 MB is allocated.
    const { error } = await parseBody(path, "{}", false, declared);
    assert.equal((error as { type?: string } | undefined)?.type === "entity.too.large", tooLarge, path);
  }
});

/** A real request stream exercises body-parser without needing a listening socket. */
async function parseBody(path: string, body: string, publicRoute = false, declaredBytes = Buffer.byteLength(body)) {
  const req = Object.assign(Readable.from([Buffer.from(body)]), {
    method: "POST", path, baseUrl: "",
    headers: { "content-type": "application/json", "content-length": String(declaredBytes) },
  }) as unknown as Request;
  const error = await new Promise<unknown>((resolve) => {
    (publicRoute ? parsePublicJsonBody : parseAuthenticatedJsonBody)(req, {} as Response, (err) => resolve(err));
  });
  return { req, error };
}

test("authenticated parsers deliver the complete 20 MB upload and 1 MB ordinary JSON to downstream handlers", async () => {
  for (const [path, bytes] of [
    ["/api/admin/v1/workspaces/ws/media", 20 * 1024 * 1024],
    ["/api/admin/v1/workspaces/ws/redirects", 1024 * 1024],
  ] as const) {
    const body = jsonOfSize(bytes);
    const { req, error } = await parseBody(path, body);
    assert.equal(error, undefined);
    assert.deepEqual(Object.keys(req.body), ["pad"]);
    assert.equal(req.body.pad.length, bytes - '{"pad":"'.length - '"}'.length);
  }
});

test("login's public parser refuses 200 KB before authentication", async () => {
  const { error } = await parseBody("/api/admin/v1/auth/login", jsonOfSize(200 * 1024), true);
  assert.equal((error as { type: string }).type, "entity.too.large");
});

test("media POST and replace reject a body above the safe JSON ceiling before buffering it", async () => {
  // raw-body rejects an oversized Content-Length before buffering the advertised upload.
  for (const path of ["/api/admin/v1/workspaces/ws/media", "/api/admin/v1/workspaces/ws/media/m1/replace"]) {
    const { error } = await parseBody(path, "{}", false, 257 * 1024 * 1024 + 1);
    assert.equal((error as { type: string }).type, "entity.too.large");
    let status: number | undefined;
    let body: unknown;
    const res = {
      headersSent: false,
      status(code: number) { status = code; return res; },
      json(value: unknown) { body = value; return res; },
    } as unknown as Response;
    respondToOversizedBody(error, {} as Request, res, () => assert.fail("oversized body should be answered"));
    assert.equal(status, 413);
    assert.deepEqual(body, TOO_LARGE);
  }
});

test("malformed authenticated JSON and errors after headers are sent are forwarded unchanged", async () => {
  for (const path of ["/api/admin/v1/workspaces/ws/media", "/api/admin/v1/workspaces/ws/redirects"]) {
    const { error } = await parseBody(path, "{not json");
    assert.equal((error as { type: string }).type, "entity.parse.failed");
    let forwarded: unknown;
    respondToOversizedBody(error, {} as Request, { headersSent: false } as Response, (err) => { forwarded = err; });
    assert.equal(forwarded, error);
  }
  const oversized = { type: "entity.too.large" };
  let forwarded: unknown;
  respondToOversizedBody(oversized, {} as Request, { headersSent: true } as Response, (err) => { forwarded = err; });
  assert.equal(forwarded, oversized);
});


test("telemetry's first authenticated parser limits decoded streamed bytes to 16 KiB", async () => {
  const { gzipSync } = await import("node:zlib");
  const valid = '{"type":"pageview","route":"/admin"}';
  const padded = Buffer.from(valid + " ".repeat(16 * 1024));
  for (const encoded of [false, true]) {
    const bytes = encoded ? gzipSync(padded) : padded;
    const req = Object.assign(Readable.from([bytes]), {
      method: "POST", path: "/API/ADMIN/v1/telemetry/", baseUrl: "",
      headers: { "content-type": "application/json", "transfer-encoding": "chunked", ...(encoded ? { "content-encoding": "gzip" } : {}) },
    }) as unknown as Request;
    const error = await new Promise<unknown>(resolve => parseAuthenticatedJsonBody(req, {} as Response, resolve));
    assert.equal((error as { type: string }).type, "entity.too.large");
    assert.equal(req.body?.type, undefined, "oversized JSON never reaches the route");
  }
  const exact = valid + " ".repeat(16 * 1024 - Buffer.byteLength(valid));
  const { req, error } = await parseBody("/api/admin/v1/telemetry", exact);
  assert.equal(error, undefined);
  assert.deepEqual(req.body, { type: "pageview", route: "/admin" });
});

// `parserLimitBytes` handed to a Jini route list (the visitor frontend-session mount) is this byte count; the parser itself is configured with the string.
test("PUBLIC_JSON_BODY_LIMIT_BYTES is the size the public parser accepts: that many bytes pass, one more is refused", async (t) => {
  const app = express();
  app.use(express.json({ limit: PUBLIC_JSON_BODY_LIMIT }));
  app.post("/probe", (_req, res) => { res.json({ ok: true }); });
  const baseUrl = await startTestServer(app, t);
  const send = (bytes: number) => fetch(`${baseUrl}/probe`, { method: "POST", headers: { "content-type": "application/json" }, body: jsonOfSize(bytes) });
  assert.equal((await send(PUBLIC_JSON_BODY_LIMIT_BYTES)).status, 200);
  assert.equal((await send(PUBLIC_JSON_BODY_LIMIT_BYTES + 1)).status, 413);
});

test("non-size errors, including null and undefined, are delegated unchanged", () => {
  const errors: unknown[] = [undefined, null, 0, "parse failed", {}, new Error("parse failed")];
  const forwarded: unknown[] = [];
  for (const error of errors) {
    respondToOversizedBody(error, {} as Request, { headersSent: false } as Response,
      value => { forwarded.push(value); });
  }
  assert.deepEqual(forwarded, errors);
  for (let index = 0; index < errors.length; index += 1) assert.equal(forwarded[index], errors[index]);
});

test("the public parser leaves gated malformed JSON for the authenticated parser to reject", async () => {
  const { req, error } = await parseBody("/api/admin/v1/workspaces/ws/redirects", "{not json", true);
  assert.equal(error, undefined);
  assert.equal(req.body, undefined);

  const authenticatedError = await new Promise<unknown>(resolve => parseAuthenticatedJsonBody(req, {} as Response, resolve));

  assert.equal((authenticatedError as { type: string }).type, "entity.parse.failed");
  assert.equal((authenticatedError as { status: number }).status, 400);
});
