/**
 * @file The first-party pageview sender for the public site, the client half of `POST /_analytics/e`
 * (ADR-035 §5). It is delivered as a declared script, never inlined: consent delivery releases it only
 * after the visitor allows analytics, holds it while the banner is off, and leaves it out of previews.
 * No cookie, no stored id. Only the path, the allowlisted UTM parameters and the referrer are sent.
 */
import type { DeclaredScript } from "@jini-ai/core/contracts/site/cookie-consent";

export const PAGEVIEW_SCRIPT_PATH = "/_analytics/pageview.js";

export const PAGEVIEW_SCRIPT_DECLARATION: DeclaredScript = { src: PAGEVIEW_SCRIPT_PATH, consent: ["analytics"] };

/** One beacon per page load, even if the consent runtime inserts the script again. */
export const PAGEVIEW_SCRIPT = `(() => {
  if (window.tovuPageviewSent || !navigator.sendBeacon) return;
  window.tovuPageviewSent = true;
  const all = new URLSearchParams(location.search);
  const campaign = new URLSearchParams();
  for (const key of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]) {
    if (all.get(key)) campaign.set(key, all.get(key));
  }
  const query = campaign.toString();
  const hit = {
    host: location.hostname,
    path: location.pathname + (query ? "?" + query : ""),
    referrer: document.referrer || null,
    kind: "pageview",
    dnt: navigator.doNotTrack === "1",
    gpc: navigator.globalPrivacyControl === true,
  };
  navigator.sendBeacon("/_analytics/e", new Blob([JSON.stringify(hit)], { type: "application/json" }));
})();
`;
