import assert from "node:assert/strict";
import test from "node:test";

import { deploymentRefusal } from "../../consent-refusal.js";
import { PUBLISH_TRUST_WIRE } from "../../publish-trust-wire.js";
import { RENAMED_TO_JINI } from "../../renamed-bundled-plugin-ids.js";
import { PUBLISHABLE_SETTINGS } from "../../settings-vocabulary.js";

test("publish handshake identity and refusal vocabulary remain compatible with existing peers", () => {
  assert.deepEqual(PUBLISH_TRUST_WIRE, {
    messageVersion: "tovu-publish-challenge-v1", peerSiteLabel: "a Tovu site", notPeerFailure: "not-a-tovu-site",
  });
});

test("the publisher migration covers the shipped renamed plugins exactly once", () => {
  assert.deepEqual(RENAMED_TO_JINI, [
    "calendly", "cloudflare", "composio", "fly", "github", "github-pages", "google-login", "google-workspace",
    "higgsfield-media", "jev", "meilisearch", "netlify", "opentelemetry", "posthog", "railway", "render",
    "resend", "s3-compatible", "sentry", "shopify", "site-compliance", "site-import", "supabase", "vercel", "wordpress",
  ]);
  assert.equal(new Set(RENAMED_TO_JINI).size, RENAMED_TO_JINI.length);
  for (const id of RENAMED_TO_JINI) assert.match(id, /^[a-z][a-z0-9-]*$/);
});

test("only public site identity settings are offered for publication with their dialog labels", () => {
  assert.deepEqual(PUBLISHABLE_SETTINGS, {
    "core.site:title": "Site title",
    "site.seo:title_template": "SEO title template",
    "site.seo:default_description": "Default description",
    "site.seo:default_og_image": "Default share image",
    "site.seo:twitter_site": "X (Twitter) handle",
  });
});

test("consent refusal preserves every blocker and requires a reviewed publication before retrying", () => {
  const problems = [
    { code: "CONSENT_UNAVAILABLE", message: "Settings unavailable." },
    { code: "CONSENT_UNAVAILABLE", message: "Policy unavailable." },
    { code: "CONSENT_UNAVAILABLE", message: "Readiness unavailable." },
  ];
  assert.deepEqual(deploymentRefusal({ problems }, {}), {
    code: "CONSENT_REVIEW_REQUIRED", error: "Review cookie consent before publishing this site.",
    blockingProblems: [
      { code: "CONSENT_UNAVAILABLE", message: "Settings unavailable." },
      { code: "CONSENT_UNAVAILABLE", message: "Policy unavailable." },
      { code: "CONSENT_UNAVAILABLE", message: "Readiness unavailable." },
    ],
    choices: [
      { id: "fix-now", label: "Fix now", href: "/consent?tab=overview", action: "Review declarations, the privacy policy and readiness before publishing again." },
      { id: "publish-without-banner", label: "Publish without banner", href: "/consent?tab=rules&intent=publish-without-banner",
        action: "Explicitly save enabled:false through PUT consent/settings, POST consent/publish with current revision ids, then retry deployment.",
        warning: "This disables the banner and optional-content enforcement on the live site too. Optional scripts may run without a visitor choice." },
    ],
  });
});
