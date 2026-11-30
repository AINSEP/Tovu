import { fireEvent, render, screen, within } from "@/__tests__/render-with-jini-kits";
import { expect, it } from "vitest";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { SiteExportTab } from "../SiteExportTab";
import { useSiteExport } from "../hooks/use-site-transfer.hooks";
import { createFakeSiteTransferPort, type SiteShare } from "../hooks/site-transfer-dependencies.hooks";

const t = (text: string) => text;
const base: SiteShare = { shareId: "backup", file: "site.tovu.zip", bytes: 40, url: null, status: "active", createdAt: "2026-10-30T17:15:00Z", downloadUrl: "/download/backup" };

it("labels backup and static exports even when their dates and sizes match", async () => {
  const port = createFakeSiteTransferPort({ listShares: async () => ({ shares: [base, { ...base, shareId: "static", file: "site-static-2026-10-30-1015.zip" }] }) });
  render(<FetchQueryProvider><SiteExportTab t={t} useExport={() => useSiteExport({ port, t })} /></FetchQueryProvider>);
  expect(await screen.findByRole("columnheader", { name: "Type" })).toBeVisible();
  expect(screen.getByText("Tovu")).toBeVisible();
  expect(screen.getByText("Static")).toBeVisible();
  expect(screen.queryByRole("columnheader", { name: "Status" })).toBeNull();
  expect(screen.queryByText("Active")).toBeNull();
  expect(screen.getAllByRole("button", { name: "Revoke" })).toHaveLength(2);
});

it.each(["revoked", "failed", "expired"] as const)("keeps the %s reason visible in place of unavailable actions", async status => {
  const label = { revoked: "Revoked", failed: "Failed", expired: "Expired" }[status];
  const port = createFakeSiteTransferPort({ listShares: async () => ({ shares: [{ ...base, status }] }) });
  render(<SiteExportTab t={t} useExport={() => useSiteExport({ port, t })} />);
  const row = (await screen.findByText("Tovu")).closest("tr")!;
  expect(within(row).getByText(label)).toBeVisible();
  expect(within(row).getByText(label).closest("td")).toBe(row.lastElementChild);
  expect(within(row).queryByRole("button", { name: "Revoke" })).toBeNull();
  expect(within(row).queryByRole("link", { name: "Download zip" })).toBeNull();
});

it("keeps deduplicated export notices in the row's warning tooltip without a detail row", async () => {
  const note = "Static copy only.";
  const omission = "No domain was given, so sitemap.xml and feed.xml were left out.";
  const port = createFakeSiteTransferPort({ listShares: async () => ({
    shares: [{ ...base, file: "static.zip", notes: [note], notices: [note, omission] }],
  }) });
  render(<SiteExportTab t={t} useExport={() => useSiteExport({ port, t })} />);
  const row = (await screen.findByText("Static")).closest("tr")!;
  const warning = within(row).getByRole("button", { name: "Warning" });
  expect(warning.closest("td")).toBe(row.firstElementChild);
  // InfoTip preserves each notice on its own line for both the description and the visible tip.
  expect(warning).toHaveAccessibleDescription(`${note}\n${omission}`);
  expect(warning).toHaveAttribute("aria-expanded", "false");
  expect(row.parentElement!.querySelector(".list-table-detail")).toBeNull();
  fireEvent.keyDown(warning, { key: "Enter" });
  expect(warning).toHaveAttribute("aria-expanded", "true");
  const bubble = screen.getByText(`${note} ${omission}`, { selector: '[role="presentation"]' });
  expect(bubble).toBeVisible();
  fireEvent.keyDown(warning, { key: "Escape" });
  expect(bubble).not.toBeInTheDocument();
  expect(warning).toHaveAttribute("aria-expanded", "false");
});

it("uses the server's theme display name in the export choices", async () => {
  const port = createFakeSiteTransferPort({ staticExportOptions: async () => ({ activeThemeId: "studio-poster", themes: [{ themeId: "studio-poster", name: "Poster Display" }] }) });
  render(<FetchQueryProvider><SiteExportTab t={t} useExport={() => useSiteExport({ port, t })} /></FetchQueryProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Choose sites to export" }));
  expect(await screen.findByText("Poster Display")).toBeInTheDocument();
  expect(screen.queryByText("studio-poster")).toBeNull();
});
