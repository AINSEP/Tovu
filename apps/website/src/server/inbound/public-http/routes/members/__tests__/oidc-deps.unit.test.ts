import assert from "node:assert/strict";
import test from "node:test";
import type { Response } from "express";
import { MemberLoginError } from "@jini-ai/user-management/server";
import { portFake } from "#src/server/__tests__/helpers/port-fake";
import {
  memberOidcCookie, memberOidcCookieHeader, memberOidcProviderId, uniqueMemberCookie,
} from "../oidc-deps.js";

const CALLBACK = "https://site.example/base/api/members/v1/workspaces/ws/oidc/google/callback?ignored=1";
const BINDING = "A_0-" + "b".repeat(39);
const invalidLogin = (error: unknown): boolean => error instanceof MemberLoginError && error.code === "LOGIN_INVALID";

for (const [kind, name, path] of [
  ["callback", "__Secure-tovu_member_login_binding", "/base/api/members/v1/workspaces/ws/oidc/google/callback"],
  ["proof", "__Secure-tovu_member_login_proof", "/base/api/members/v1/workspaces/ws/oidc/google/verify-email"],
] as const) {
  test(`OIDC ${kind} headers issue and clear the same host-only cookie scope`, t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-28T12:00:00.000Z") });
    const issued = memberOidcCookieHeader({ callbackUrl: CALLBACK, kind, binding: BINDING });
    const [value, ...attributes] = issued.split("; ");
    assert.equal(value, `${name}=${BINDING}`);
    assert.deepEqual(new Set(attributes), new Set([
      "Max-Age=600", `Path=${path}`, "Expires=Sat, 28 Nov 2026 12:10:00 GMT", "HttpOnly", "Secure", "SameSite=Lax",
    ]));
    const [cleared, ...clearAttributes] = memberOidcCookieHeader({ callbackUrl: CALLBACK, kind }).split("; ");
    assert.equal(cleared, `${name}=`);
    assert.deepEqual(new Set(clearAttributes), new Set([
      `Path=${path}`, "Expires=Thu, 01 Jan 1970 00:00:00 GMT", "HttpOnly", "Secure", "SameSite=Lax",
    ]));
  });

  test(`OIDC ${kind} header refuses malformed binding lengths and alphabet`, () => {
    for (const binding of ["", "a".repeat(42), "a".repeat(44), "!" + "a".repeat(42)]) {
      assert.throws(() => memberOidcCookieHeader({ callbackUrl: CALLBACK, kind, binding }), invalidLogin);
    }
  });
}

test("OIDC header binding rejects a final newline after 43 valid characters", () => {
  assert.throws(() => memberOidcCookieHeader({ callbackUrl: CALLBACK, kind: "callback", binding: `${BINDING}\n` }), invalidLogin);
});

test("OIDC response-cookie binding rejects a final newline before writing any cookie", () => {
  const writes: unknown[] = [];
  const res: Response = portFake<Response>({ cookie: (...args: unknown[]) => { writes.push(args); return res; } });
  assert.throws(() => memberOidcCookie({ res, callbackUrl: CALLBACK, kind: "proof", binding: `${BINDING}\n` }), invalidLogin);
  assert.deepEqual(writes, []);
});

test("OIDC cookie lookup returns only the requested decoded bearer or absence", () => {
  assert.equal(uniqueMemberCookie({ req: { headers: {} }, name: "binding" }), undefined);
  assert.equal(uniqueMemberCookie({ req: { headers: { cookie: "other=one" } }, name: "binding" }), undefined);
  assert.equal(uniqueMemberCookie({ req: { headers: { cookie: "other=one; binding=hello%2Bworld; binding-extra=ignored" } }, name: "binding" }), "hello+world");
});

test("OIDC cookie lookup refuses duplicate bearer names even with surrounding whitespace", () => {
  for (const cookie of ["binding=first; binding=second", "binding=first;\t binding =second"]) {
    assert.throws(() => uniqueMemberCookie({ req: { headers: { cookie } }, name: "binding" }), invalidLogin);
  }
});

test("OIDC provider ids accept the shortest name and 64-character boundary", () => {
  for (const providerId of ["a", "google-9", "a".repeat(64)]) {
    assert.equal(memberOidcProviderId({ req: { params: { providerId } } }), providerId);
  }
});

test("OIDC provider ids refuse missing names, invalid characters and 65 characters", () => {
  assert.throws(() => memberOidcProviderId({ req: { params: {} } }), invalidLogin);
  for (const providerId of ["", "Google", "9google", "google/extra", "a".repeat(65)]) {
    assert.throws(() => memberOidcProviderId({ req: { params: { providerId } } }), invalidLogin);
  }
});

test("OIDC provider id rejects a final newline after an otherwise valid name", () => {
  assert.throws(() => memberOidcProviderId({ req: { params: { providerId: "google\n" } } }), invalidLogin);
});
