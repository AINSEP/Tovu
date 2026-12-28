import { describe, expect, it } from "vitest";
import type { SiteImport, SiteShare } from "../hooks/site-transfer-dependencies.hooks";
import { exportRowNamer, importRowNamer, shareTypeLabel } from "../site-transfer-row-names";

const t = (key: string): string => key;
const share = (overrides: Partial<SiteShare> = {}): SiteShare =>
  ({ shareId: "a", file: "site.tovu.zip", bytes: 1, url: null, status: "active", createdAt: "2026-11-03T10:00:00.000Z", ...overrides });
const siteImport = (overrides: Partial<SiteImport> = {}): SiteImport =>
  ({ importId: "a", source: { url: "https://example.com/s/abc" }, newSiteName: "copy", state: "ready", createdAt: "2026-11-03T11:00:00.000Z", ...overrides });

describe("exportRowNamer", () => {
  it("names an export by its type and date", () => {
    const name = exportRowNamer({ shares: [share(), share({ shareId: "b", file: "site-static.zip", createdAt: "2026-11-03T12:30:00.000Z" })], t });
    expect(name(share())).toBe("Tovu backup 2026-11-03 10:00");
    expect(name(share({ shareId: "b", file: "site-static.zip" }))).toBe("Static site 2026-11-03 12:30");
  });

  it("numbers exports made in the same minute, so their buttons never share a name", () => {
    const first = share(), second = share({ shareId: "b", createdAt: "2026-11-03T10:00:40.000Z" });
    const name = exportRowNamer({ shares: [first, second], t });
    expect([name(first), name(second)]).toEqual(["Tovu backup 2026-11-03 10:00 (1)", "Tovu backup 2026-11-03 10:00 (2)"]);
  });

  it("still names an export the list did not draw, rather than leaving a blank name", () => {
    expect(exportRowNamer({ shares: [], t })(share())).toBe("Tovu backup 2026-11-03 10:00");
  });

  it("tells a Tovu backup from a static site by its file", () => {
    expect([shareTypeLabel({ share: { file: "a.tovu.zip" }, t }), shareTypeLabel({ share: { file: "a.zip" }, t })]).toEqual(["Tovu backup", "Static site"]);
  });
});

describe("importRowNamer", () => {
  it("names an import by its new site, where it came from and when", () => {
    const name = importRowNamer({ imports: [siteImport(), siteImport({ importId: "b", newSiteName: null, source: { uploadId: "u" } })], t });
    expect(name(siteImport())).toBe("copy, example.com/s/abc, 2026-11-03 11:00");
    expect(name(siteImport({ importId: "b", newSiteName: null, source: { uploadId: "u" } }))).toBe("Uploaded zip, 2026-11-03 11:00");
  });

  it("numbers imports of the same site, source and minute", () => {
    const first = siteImport(), second = siteImport({ importId: "b" });
    const name = importRowNamer({ imports: [first, second], t });
    expect([name(first), name(second)]).toEqual(["copy, example.com/s/abc, 2026-11-03 11:00 (1)", "copy, example.com/s/abc, 2026-11-03 11:00 (2)"]);
  });

  it("still names an import the list did not draw", () => {
    expect(importRowNamer({ imports: [], t })(siteImport())).toBe("copy, example.com/s/abc, 2026-11-03 11:00");
  });
});
