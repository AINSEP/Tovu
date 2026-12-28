import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import { createRouteDeps } from "#src/server/runtime/composition/app";
import { consentFixture } from "#src/features/consent/__tests__/fixture";
import { captureStaticSite, staticDownloadLayout } from "../static-download-host.js";

/**
 * @file The static copy of a site whose owner published cookie consent. A copy names the theme it
 * exports, so its pages render through the loopback app a theme screenshot uses; that app once counted
 * every request as a private preview and left the banner, its loader and the Cookie settings link out
 * of the copy while the live site had them. The copy must carry the loader, the loader file, and the
 * banner's privacy and cookie-settings links, in the capture and in the portable download layout.
 */

for (const themeId of ["tovu-starter", "tovu-theme"]) {
  test(`the static copy of ${themeId} keeps the published cookie banner, its privacy link and its settings link`, { timeout: 120_000 }, async (t) => {
    const deps = createRouteDeps();
    deps.originRegistry.canonicalOrigin = async () => ({ scheme: "https", host: "export.example.test", source: "workspace-setting", verifiedAt: "2026-10-30T00:00:00Z" });
    // The in-memory root has no attached banner plugin; the site composition supplies this port.
    deps.cookieConsent = { regionResolvers: async () => [] };
    await deps.siteConsentReady;
    const consent = consentFixture({ t });
    const saved = await consent.service.saveDraft({ principalId: "owner", config: consent.config, expectedDraftId: null });
    await consent.service.publish({ principalId: "owner", draftId: saved.revision.id, expectedPublishedId: null });
    deps.consentStore = consent.store;

    const copy = await captureStaticSite({
      render: (required) => deps.exportSiteBound({ ...required, includeThemePreviews: false }),
      context: async () => ({ name: "Site", slug: "site", theme: themeId, themeId }),
      now: () => new Date("2026-12-01T00:00:00Z"),
    }, { themeId });
    assert.ok(!("reason" in copy), `the copy must be produced: ${JSON.stringify(copy)}`);

    const home = copy.files.find((file) => file.path === "index.html");
    assert.ok(home, "the copy has a home page");
    assert.match(home.content.toString(), /<script src="\/_consent\/load\.js" defer data-jini-consent-loader>/, "the home page loads the consent banner");
    const loader = copy.files.find((file) => file.path === "_consent/load.js");
    assert.ok(loader, "the loader the page names is in the copy");
    const loaderSource = loader.content.toString();
    assert.match(loaderSource, /href=\\"\/privacy\\"[^>]*>Privacy policy</, "the banner links to the privacy policy");
    assert.match(loaderSource, /data-consent-open>Cookie settings</, "the page keeps a link that reopens the cookie settings");

    // The portable download rebases the loader beside the pages that name it.
    const layout = staticDownloadLayout({ copy, copies: [copy], activeThemeId: themeId });
    const pagePath = `sites/${themeId}/index.html`;
    assert.ok(layout.some((file) => file.path === `sites/${themeId}/_consent/load.js`), "the download carries the loader file");
    assert.match(layout.find((file) => file.path === pagePath)?.content.toString() ?? "", /<script src="_consent\/load\.js" defer data-jini-consent-loader>/, "the downloaded page loads its own copy of the loader");
  });
}
