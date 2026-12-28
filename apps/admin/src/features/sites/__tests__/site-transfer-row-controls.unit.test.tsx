import { render, screen, within } from "@/__tests__/render-with-jini-kits";
import { describe, expect, it } from "vitest";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { SiteExportTab } from "../SiteExportTab";
import { SiteImportTab } from "../SiteImportTab";
import { createFakeSiteTransferPort, type SiteImport, type SiteShare, type SiteTransferPort } from "../hooks/site-transfer-dependencies.hooks";
import { useSiteExport, useSiteImport } from "../hooks/use-site-transfer.hooks";
import { t as sitesTranslator } from "../sites-i18n";

/**
 * @file Every row of the Export and Import tables repeats the same buttons. A screen reader (or an
 * agent resolving controls by role and accessible name) can only tell the rows apart if each
 * control's name ends with its own row's identity, so no two controls on these screens share a name.
 */

const t = (key: string): string => key;
const credentialWarnings = [{ path: "media/notes.txt", kind: "Password" }];

const shares: SiteShare[] = [
  // Two backups in the same minute: told apart by their number. The first waits for "I understand".
  { shareId: "a", file: "one.tovu.zip", bytes: 1, url: "https://example.com/_share/a/one.tovu.zip", status: "active",
    createdAt: "2026-11-03T10:00:00.000Z", hasEncryptedKeys: true, credentialWarnings, needsAcknowledgement: true },
  { shareId: "b", file: "two.tovu.zip", bytes: 1, url: "https://example.com/_share/b/two.tovu.zip", status: "active", createdAt: "2026-11-03T10:00:40.000Z" },
  { shareId: "c", file: "site-static.zip", bytes: 1, url: null, status: "active", createdAt: "2026-11-03T11:00:00.000Z" },
  { shareId: "d", file: "old.tovu.zip", bytes: 1, url: null, status: "revoked", createdAt: "2026-11-02T09:00:00.000Z" },
];

const imports: SiteImport[] = [
  { importId: "i1", source: { url: "https://example.com/s/abc" }, newSiteName: "copy", state: "needs-owner", createdAt: "2026-11-03T11:00:00.000Z" },
  { importId: "i2", source: { url: "https://example.com/s/abc" }, newSiteName: "copy", state: "needs-owner", createdAt: "2026-11-03T11:00:30.000Z" },
  { importId: "i3", source: { uploadId: "u" }, newSiteName: "from-zip", state: "ready", adminUrl: "https://localhost:3002/admin", createdAt: "2026-11-03T12:00:00.000Z",
    warnings: ["Skipped theme"], credentialWarnings },
  { importId: "i4", source: { uploadId: "u" }, newSiteName: "other-zip", state: "ready", adminUrl: "https://localhost:3003/admin", createdAt: "2026-11-03T12:00:00.000Z" },
];

function renderExport(port: SiteTransferPort, translate: (key: string) => string = t) {
  render(<FetchQueryProvider><SiteExportTab t={translate} useExport={() => useSiteExport({ port, t: translate })} /></FetchQueryProvider>);
}

function renderImport(port: SiteTransferPort) {
  render(<FetchQueryProvider><SiteImportTab t={t} useImport={() => useSiteImport({ port, t })} /></FetchQueryProvider>);
}

/** The controls a table row repeats: buttons, links, checkboxes and the Show files disclosure. */
function rowControls(row: HTMLElement): HTMLElement[] {
  return [...row.querySelectorAll<HTMLElement>("button, a[href], input[type=checkbox], summary, [role=button]")];
}

function names(controls: readonly HTMLElement[]): string[] {
  return controls.map(control => control.getAttribute("aria-label") ?? control.textContent ?? "");
}

describe("Export table", () => {
  it("names every row's controls for that row, so no two share a name", async () => {
    renderExport(createFakeSiteTransferPort({ savedKeysAccess: async () => ({ isOwner: true }), listShares: async () => ({ shares }) }));
    const table = await screen.findByRole("table", { name: "Exports" });
    const body = table.querySelector("tbody")!;
    const controls = rowControls(body);
    const first = "Tovu backup 2026-11-03 10:00 (1)", second = "Tovu backup 2026-11-03 10:00 (2)", third = "Static site 2026-11-03 11:00";
    // Document order: a row's own actions, then its detail line (I understand, Show files).
    expect(names(controls)).toEqual([
      `Reveal password ${first}`, `Copy link ${first}`, `Download zip ${first}`, `Revoke ${first}`,
      `I understand this export may contain credentials ${first}`, `Show files ${first}`,
      `Copy link ${second}`, `Download zip ${second}`, `Revoke ${second}`,
      `Download zip ${third}`, `Revoke ${third}`,
    ]);
    for (const control of controls) expect(control, control.outerHTML.slice(0, 120)).toHaveAccessibleName(names([control])[0]!);
    expect(new Set(names(controls)).size, "no two controls in the table share a name").toBe(controls.length);
    // The same verb is still the first word, so what is on screen is part of every name.
    expect(within(body).getAllByRole("button", { name: /^Revoke / })).toHaveLength(3);
  });
});

describe("Export table in another language", () => {
  it("builds each name from the admin's translated words, not English ones", async () => {
    const de = (key: string) => sitesTranslator({ locale: "de", key });
    for (const word of ["Revoke", "Copy link", "Download zip", "Tovu backup"]) expect(de(word), `${word} has a German entry`).not.toBe(word);
    renderExport(createFakeSiteTransferPort({ listShares: async () => ({ shares: [shares[1]!] }) }), de);
    const body = (await screen.findByRole("table")).querySelector("tbody")!;
    const row = "Tovu backup 2026-11-03 10:00".replace("Tovu backup", de("Tovu backup"));
    expect(names(rowControls(body))).toEqual([`${de("Copy link")} ${row}`, `${de("Download zip")} ${row}`, `${de("Revoke")} ${row}`]);
  });
});

describe("Import table", () => {
  it("names every row's controls for that row, so no two share a name", async () => {
    renderImport(createFakeSiteTransferPort({ listImports: async () => ({ imports }) }));
    const table = await screen.findByRole("table", { name: "Past imports" });
    const body = table.querySelector("tbody")!;
    const controls = rowControls(body);
    const copy = "copy, example.com/s/abc, 2026-11-03 11:00";
    expect(names(controls)).toEqual([
      `Finish setup ${copy} (1)`, `Finish setup ${copy} (2)`,
      "Warning from-zip, Uploaded zip, 2026-11-03 12:00", "Open from-zip, Uploaded zip, 2026-11-03 12:00",
      "Show files from-zip, Uploaded zip, 2026-11-03 12:00",
      "Open other-zip, Uploaded zip, 2026-11-03 12:00",
    ]);
    for (const control of controls) expect(control, control.outerHTML.slice(0, 120)).toHaveAccessibleName(names([control])[0]!);
    expect(new Set(names(controls)).size, "no two controls in the table share a name").toBe(controls.length);
  });
});
