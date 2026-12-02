import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import { portFake } from "#src/server/__tests__/helpers/port-fake";
import { resolvePerVisitorResponse } from "../response.js";

/** Only the incoming headers/query and outgoing cookie port are faked; the host policy stays real. */
function policy({ cookie, query = {}, forwardedProto, exportHeader }: {
  cookie?: string; query?: Request["query"]; forwardedProto?: string | undefined; exportHeader?: string;
}, _optional = {}) {
  const cleared: unknown[][] = [];
  const req = portFake<Request>({
    query, protocol: "http", headers: { cookie, "x-forwarded-proto": forwardedProto },
    header: ((name: string) => name === "x-tovu-static-export" ? exportHeader : undefined) as Request["header"],
  });
  const res: Response = portFake<Response>({ clearCookie: (...args: unknown[]) => { cleared.push(args); return res; } });
  return { result: resolvePerVisitorResponse({ req, res }), cleared };
}

for (const [name, input, cacheControl] of [
  ["anonymous", {}, "public, max-age=60, stale-while-revalidate=300"],
  ["unrelated cookie", { cookie: "preferences=dark" }, "public, max-age=60, stale-while-revalidate=300"],
  ["malformed flash", { cookie: "tovu_form_flash=%7Bbroken" }, "public, max-age=60, stale-while-revalidate=300"],
  ["empty member cookie", { cookie: "tovu_member_session=" }, "private, no-store"],
  ["unverified member cookie", { cookie: "tovu_member_session=expired-token" }, "private, no-store"],
  ["static export", { exportHeader: "1" }, "private, no-store"],
] as const) {
  test(`per-visitor response: ${name} selects the correct cache policy without clearing a flash`, () => {
    const actual = policy(input);
    assert.deepEqual(actual.result, { result: undefined, cacheControl });
    assert.deepEqual(actual.cleared, []);
  });
}

for (const [forwardedProto, secure] of [[undefined, false], ["https, http", true]] as const) {
  test(`a validation flash restores matching fields and clears its cookie once with secure=${secure}`, () => {
    const actual = policy({
      cookie: 'tovu_form_flash=%7B%22slug%22%3A%22contact%22%2C%22values%22%3A%7B%22email%22%3A%22visitor%40example.test%22%7D%7D',
      query: { form: "contact", form_status: "validation", form_errors: '[{"field":"name","reason":"required"}]' },
      forwardedProto,
    });
    assert.deepEqual(actual.result, {
      cacheControl: "private, no-store",
      result: { kind: "validation", slug: "contact", fieldErrors: [{ field: "name", reason: "required" }], values: { email: "visitor@example.test" } },
    });
    assert.deepEqual(actual.cleared, [["tovu_form_flash", { httpOnly: true, path: "/", sameSite: "lax", secure }]]);
  });
}

test("a different form's flash is consumed privately without leaking its values into the requested form", () => {
  const actual = policy({
    cookie: `tovu_form_flash=${encodeURIComponent('{"slug":"other-form","values":{"email":"private@example.test"}}')}`,
    query: { form: "contact", form_status: "validation" },
  });
  assert.deepEqual(actual.result, { cacheControl: "private, no-store", result: { kind: "validation", slug: "contact", fieldErrors: [] } });
  assert.deepEqual(actual.cleared, [["tovu_form_flash", { httpOnly: true, path: "/", sameSite: "lax", secure: false }]]);
});

test("a flash without form query parameters is still read once and makes the clearing response private", () => {
  const actual = policy({ cookie: `tovu_form_flash=${encodeURIComponent('{"slug":"contact","values":{"name":"Private visitor"}}')}` });
  assert.deepEqual(actual.result, { cacheControl: "private, no-store", result: undefined });
  assert.deepEqual(actual.cleared, [["tovu_form_flash", { httpOnly: true, path: "/", sameSite: "lax", secure: false }]]);
});

test("a form result without a flash remains private and keeps the query's result", () => {
  const actual = policy({ query: { form: "contact", form_status: "success" } });
  assert.deepEqual(actual.result, { cacheControl: "private, no-store", result: { kind: "success", slug: "contact" } });
  assert.deepEqual(actual.cleared, []);
});
