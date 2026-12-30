import { readFileSync } from "node:fs";
import path from "node:path";
import { act, screen } from "@testing-library/react";
import { createRoot, type Root } from "react-dom/client";
import { forwardBrowserTelemetry, parseBrowserTelemetry } from "@jini-ai/cms/admin-http/routes/system/browser-telemetry";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mountAdminRoot } from "../../admin-root";
import { adminTelemetry } from "../../lib/browser-telemetry";
import { FetchQueryProvider } from "../fetch-query-provider.test-helper";
import { incidentRecords } from "../incident-log.test-helper";

vi.hoisted(() => { vi.stubEnv("MODE", "production"); });
// Cleanup restores the test mode, and the telemetry sender reads the mode on every send.
beforeEach(() => { vi.stubEnv("MODE", "production"); });

const html = readFileSync(path.resolve(__dirname, "../../../index.html"), "utf8");
let root: Root | undefined;

function installBootMarkup(): HTMLElement {
  document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
  return document.getElementById("root")!;
}

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = undefined;
  document.body.replaceChildren();
  document.documentElement.lang = "";
  adminTelemetry.setSignedIn(false);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("offers reload when the admin bootstrap never reaches React", () => {
  installBootMarkup();
  expect(screen.getByRole("status")).toHaveTextContent("Waiting for Tovu Admin to open");
  expect(screen.getByText("Reload Tovu Admin", { selector: "a[href]" })).toHaveAttribute("href", "");
});

it.each([false, true])("recovers above the session provider with one matching incident (session admitted=%s)", async (admitted) => {
  const host = installBootMarkup();
  document.documentElement.lang = admitted ? "de" : "en";
  const tracker = { error: vi.fn(), capture: vi.fn() };
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, request) => {
    const parsed = parseBrowserTelemetry({ body: JSON.parse(String(request?.body)) });
    if (!parsed.ok) return new Response(null, { status: parsed.status });
    forwardBrowserTelemetry({ deps: { tracker }, event: parsed.event, principalId: "owner" });
    return new Response(null, { status: 204 });
  });
  const local = vi.spyOn(console, "error").mockImplementation(() => {});
  const guestReport = vi.fn();
  vi.stubGlobal("fetch", fetch);
  adminTelemetry.setSignedIn(admitted);
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const failure = new Error(`tovu_ak_0123456789ab.${secret}`);

  await act(async () => {
    root = mountAdminRoot({ element: host, createRoot, queryProvider: FetchQueryProvider }, {
      useAdminSessionHook: () => { throw failure; },
      guestRecovery: { report: guestReport },
    });
  });

  const recovery = screen.getByRole("alert");
  expect(recovery).toHaveTextContent(admitted ? "Die Verwaltung konnte nicht geöffnet werden." : "Admin could not open.");
  const reference = recovery.textContent?.match(/ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}/)?.[0];
  expect(reference).toBeDefined();
  expect(recovery).toHaveTextContent(`${admitted ? "Referenz" : "Reference"} ${reference}.`);
  expect(screen.getByRole("button", { name: admitted ? "Verwaltung erneut öffnen" : "Try opening admin again" })).toBeVisible();
  expect(screen.queryByText("Reload Tovu Admin")).toBeNull();
  expect(local).toHaveBeenCalledTimes(1);
  expect(incidentRecords({ calls: local.mock.calls })).toEqual([expect.objectContaining({
    level: "error", message: expect.stringContaining(reference!), meta: expect.objectContaining({ errorId: reference }),
  })]);
  expect(guestReport).toHaveBeenCalledExactlyOnceWith({ code: "ADMIN_RENDER_FAILED", errorId: reference });
  expect(JSON.stringify(local.mock.calls)).not.toContain(secret);
  const expectedDelivery = ["/api/admin/v1/telemetry", expect.objectContaining({
    method: "POST", credentials: "same-origin", keepalive: true,
    body: JSON.stringify({ type: "error", message: `admin.root.render failed. Reference ${reference}.`, stack: "", route: "/admin" }),
  })];
  expect(fetch.mock.calls).toEqual(admitted ? [expectedDelivery] : []);
  expect(tracker.error.mock.calls).toEqual(admitted ? [[
    { error: expect.objectContaining({ message: expect.stringContaining(reference!) }) },
    { context: { operation: "admin.browser.error", attributes: { source: "admin-browser", route: "/admin" } } },
  ]] : []);
});
