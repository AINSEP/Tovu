import assert from "node:assert/strict";
import test from "node:test";

import type { ProviderProtocol } from "@jini-ai/agent-runtime/providers/tool-turn";
import { siteAssistantEnvFallbacks } from "../runtime/composition/modules/site-assistant-preflight.js";

/** The remaining env fallback only supplies endpoints for saved Google credentials.
 * Non-Google keys must never be sent to that deployment endpoint. */

const ALL_ENV_SET: NodeJS.ProcessEnv = {
  GEMINI_API_KEY: "gemini-key",
  TOVU_SITE_ASSISTANT_BASE_URL: "https://example.invalid/base",
  TOVU_SITE_ASSISTANT_MODEL: "some-model",
};

for (const protocol of ["anthropic", "openai", "azure"] as const satisfies readonly ProviderProtocol[]) {
  test(`site assistant env fallbacks: ${protocol} ignores the Google endpoint, even when all env values are set`, () => {
    assert.deepEqual(siteAssistantEnvFallbacks({ env: ALL_ENV_SET, protocol }), {
      baseUrl: undefined,
    });
  });
}

test("site assistant env fallbacks: google reads and trims the endpoint", () => {
  const result = siteAssistantEnvFallbacks(
    { env: {
      GEMINI_API_KEY: "  k  ",
      TOVU_SITE_ASSISTANT_BASE_URL: " https://proxy.example ",
      TOVU_SITE_ASSISTANT_MODEL: " gemini-x ",
    },
    protocol: "google" },
  );
  assert.deepEqual(result, { baseUrl: "https://proxy.example" });
});

test("site assistant env fallbacks: google with a whitespace-only endpoint gets undefined", () => {
  const result = siteAssistantEnvFallbacks(
    { env: {
      GEMINI_API_KEY: "   ",
      TOVU_SITE_ASSISTANT_BASE_URL: "\t",
      TOVU_SITE_ASSISTANT_MODEL: "",
    },
    protocol: "google" },
  );
  assert.deepEqual(result, { baseUrl: undefined });
});
