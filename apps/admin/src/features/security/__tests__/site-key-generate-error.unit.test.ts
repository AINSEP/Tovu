import { readApiRefusal } from "../hooks/site-key-dependencies.hooks";
import { describe, expect, it } from "vitest";

import { ApiError, describeApiError } from "@/lib/admin-http/request";
import { classifySiteKeyGenerateError } from "@jini-ai/integrations/react/site-key/hooks/use-site-key.hooks";

/**
 * @file `classifySiteKeyGenerateError` against the refusals `POST .../site-key/generate` sends
 * since 2026-09-29 (`routes/system/site-key.ts`'s `REFUSALS`): each is `409 {error: CODE,
 * detail}`, which `lib/api.ts`'s `request` turns into an `ApiError` whose message is the code and
 * whose body carries the plain-words `detail`. `ENV_VAR_ACTIVE` is no longer sent.
 */

const t = (key: string): string => key;

function refusal(code: string, detail: string): ApiError {
  return new ApiError({ message: code, status: 409 }, { code: undefined, body: { error: code, detail } });
}

describe("classifySiteKeyGenerateError", () => {
  it("KEY_DEPENDENT_DATA → 'locked', carrying the server's own words", () => {
    const detail = "This site has saved credentials locked with a site key that is not on this computer.";
    expect(classifySiteKeyGenerateError({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, e: refusal("KEY_DEPENDENT_DATA", detail), t })).toEqual({ kind: "locked", code: "KEY_DEPENDENT_DATA", detail });
  });

  it("KEY_MISMATCH → 'locked'", () => {
    const detail = "The site key on this computer is not the one this site's saved credentials were locked with.";
    expect(classifySiteKeyGenerateError({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, e: refusal("KEY_MISMATCH", detail), t })).toEqual({ kind: "locked", code: "KEY_MISMATCH", detail });
  });

  it("KEY_INVALID and SITE_META_UNREADABLE → 'refused', carrying the server's own words", () => {
    expect(classifySiteKeyGenerateError({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, e: refusal("KEY_INVALID", "not a valid key"), t })).toEqual({ kind: "refused", code: "KEY_INVALID", detail: "not a valid key" });
    expect(classifySiteKeyGenerateError({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, e: refusal("SITE_META_UNREADABLE", "cannot be read"), t })).toEqual({ kind: "refused", code: "SITE_META_UNREADABLE", detail: "cannot be read" });
  });

  it("ALREADY_EXISTS (a production race) → 'already-exists'", () => {
    expect(classifySiteKeyGenerateError({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, e: refusal("ALREADY_EXISTS", "exists"), t })).toEqual({ kind: "already-exists" });
  });

  it("ENV_VAR_ACTIVE is no longer a known code → 'generic'", () => {
    expect(classifySiteKeyGenerateError({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, e: new ApiError({ message: "ENV_VAR_ACTIVE", status: 409 }), t }).kind).toBe("generic");
  });

  it("a non-ApiError → 'generic'", () => {
    expect(classifySiteKeyGenerateError({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, e: new Error("boom"), t })).toEqual({ kind: "generic", detail: "unknown error" });
  });

  it("classifies a null rejection as a generic failure with the unknown-error fallback", () => {
    expect(classifySiteKeyGenerateError({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, e: null, t })).toEqual({ kind: "generic", detail: "unknown error" });
  });
});
