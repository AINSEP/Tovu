import { fireEvent, render, screen, waitFor, within } from "@/__tests__/render-with-jini-kits";
import { afterEach, expect, it, vi } from "vitest";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { SiteExportTab } from "../SiteExportTab";
import { SiteImportTab } from "../SiteImportTab";
import { defaultSiteTransferPort } from "../hooks/site-transfer-dependencies.hooks";
import { useSiteExport, useSiteImport } from "../hooks/use-site-transfer.hooks";
import { t as sitesTranslator } from "../sites-i18n";

/** The real UI/controller/HTTP adapter journey. Only the remote HTTP service is simulated;
 * archive crypto, authorization and durable registry verification belong to Jobs 1 and 2. */
const t = (key: string) => key;
const archivePassword = "generated-password-for-this-export";
const omission = "Left out posts.content row 123.";
const share = { shareId: "share-1", file: "site.tovu.zip", bytes: 1024, url: null, status: "active", createdAt: "2026-10-31T12:00:00Z", downloadUrl: "/download", hasEncryptedKeys: true, notices: [omission] };
const pending = { importId: "import-1", source: { uploadId: "upload-1" }, newSiteName: "copy", state: "needs-owner", hasEncryptedKeys: true, createdAt: "2026-10-31T12:00:00Z" };
// The row's buttons are named for their own export or import: the verb, then what it is and when.
const DOWNLOAD_ZIP = "Download zip Tovu backup 2026-10-31 12:00";
const FINISH_SETUP = "Finish setup copy, Uploaded zip, 2026-10-31 12:00";
type Call = { path: string; method: string; body?: string; credentials?: RequestCredentials };

function service({ matched = false, owner = true, seededOwner = owner, carriesKeys = true, revealFails = false }: { matched?: boolean; owner?: boolean; seededOwner?: boolean; carriesKeys?: boolean; revealFails?: boolean } = {}) {
  const calls: Call[] = [];
  let exported = false;
  let polled = false;
  let completed = false;
  function shareResponse({ path, method, body }: Call) {
    if (path.endsWith("/site-shares/share-1/password")) return revealFails
      ? Response.json({ code: "FORBIDDEN", message: "Only the owner can reveal passwords." }, { status: 403 })
      : Response.json({ password: archivePassword }, { headers: { "Cache-Control": "no-store" } });
    if (path.endsWith("/site-shares") && method === "POST") {
      if (!polled) { polled = true; return Response.json({ jobId: "job-1", phase: "preparing" }); }
      exported = true;
      return Response.json({ ...share, hasEncryptedKeys: JSON.parse(String(body)).includeSavedKeys ?? calls.some(call => call.body === '{"includeSavedKeys":true}') });
    }
    if (path.endsWith("/site-shares")) return Response.json({ shares: exported ? [share] : [] });
  }
  function importResponse(path: string) {
    if (path.endsWith("/site-imports/import-1/owner")) {
      completed = true;
      return Response.json({ ...pending, state: "ready", warnings: [omission, "Saved keys were left out: incorrect password."] });
    }
    if (path.endsWith("/site-imports")) return Response.json({ imports: completed
      ? [{ ...pending, state: "ready", warnings: [omission, "Saved keys were left out: incorrect password."] }]
      : [{ ...pending, hasEncryptedKeys: carriesKeys, ...(matched ? { matches: [{ siteId: "existing", name: "Copy" }], choices: ["update", "new"] } : {}) }] });
  }
  function accountResponse(path: string) {
    if (path.endsWith("/auth/me")) return Response.json({ user: { id: "caller", username: "admin" } });
    if (path.endsWith("/users")) return Response.json({ users: [{ principalId: "caller", isOwner: owner, canRename: !seededOwner }] });
    if (path.endsWith("/static/options")) return Response.json({ activeThemeId: "", themes: [] });
  }
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = String(url);
    const body = init?.body instanceof Blob ? await init.body.text() : init?.body as string | undefined;
    const method = init?.method ?? "GET";
    const call = { path, method, body, credentials: init?.credentials };
    calls.push(call);
    const response = accountResponse(path) ?? shareResponse(call) ?? importResponse(path);
    if (response) return response;
    throw new Error(`Unexpected HTTP request: ${method} ${path}`);
  });
  return calls;
}

function exportScreen(clipboard = { writeText: vi.fn(async (_text: string) => {}) }) {
  return render(<FetchQueryProvider><SiteExportTab t={t} useExport={({ t }) => useSiteExport({ port: defaultSiteTransferPort, t }, { clipboard })} /></FetchQueryProvider>);
}

function importScreen() {
  return render(<FetchQueryProvider><SiteImportTab t={t} useImport={({ t }) => useSiteImport({ port: defaultSiteTransferPort, t })} /></FetchQueryProvider>);
}

afterEach(() => { vi.unstubAllGlobals(); });

it("exports without a saved-keys option or saved-key request payload", async () => {
  const calls = service();
  exportScreen();
  expect(screen.queryByLabelText("Include saved keys")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Export Tovu site" }));
  await screen.findByRole("link", { name: DOWNLOAD_ZIP });
  expect(calls.filter(call => call.method === "POST").map(call => call.body)).toEqual(["{}", '{"jobId":"job-1"}']);
  expect(calls.some(call => call.path.endsWith("/password"))).toBe(false);
}, 10000);


it("withholds key export and reveal from a non-owner even with a saved encrypted export", async () => {
  const calls = service({ owner: false });
  // First create a history record without going through the owner-only UI.
  await defaultSiteTransferPort.createShare({});
  await defaultSiteTransferPort.createShare({ jobId: "job-1" });
  exportScreen();
  await screen.findByRole("link", { name: DOWNLOAD_ZIP });
  await waitFor(() => expect(calls.some(call => call.path.endsWith("/users"))).toBe(true));
  expect(screen.queryByLabelText("Include saved keys")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Reveal password/ })).toBeNull();
  expect(calls.some(call => call.path.endsWith("/password"))).toBe(false);
}, 10000);

/** Notices live in a warning sign's tooltip, which is the sign's accessible description. */
function signedNotices(root: HTMLElement): string {
  return within(root).queryAllByRole("button", { name: /^Warning/ })
    .map(sign => document.getElementById(sign.getAttribute("aria-describedby") ?? "")?.textContent ?? "").join("\n");
}

it("keeps export omissions visible without retrieving any key password", async () => {
  const calls = service({ revealFails: true });
  exportScreen();
  fireEvent.click(screen.getByRole("button", { name: "Export Tovu site" }));
  // An export's notices are in its detail line under the row, not on the Status column's sign.
  await waitFor(() => expect(document.querySelector(".list-table-detail")?.textContent).toContain(omission));
  expect(document.querySelector(".site-transfer-status .site-transfer-notice-tip")).toBeNull();
  expect(calls.some(call => call.path.endsWith("/password"))).toBe(false);
  expect(screen.queryByDisplayValue(archivePassword)).toBeNull();
}, 10000);

it("does not treat another wildcard policy owner as the designated site owner", async () => {
  const calls = service({ owner: true, seededOwner: false });
  await defaultSiteTransferPort.createShare({});
  await defaultSiteTransferPort.createShare({ jobId: "job-1" });
  exportScreen();
  await screen.findByRole("link", { name: DOWNLOAD_ZIP });
  await waitFor(() => expect(calls.some(call => call.path.endsWith("/users"))).toBe(true));
  expect(screen.queryByLabelText("Include saved keys")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Reveal password/ })).toBeNull();
}, 10000);

it("keeps the saved keys password separate, submits it as a form field, and retains notices after refresh", async () => {
  const calls = service();
  const first = importScreen();
  fireEvent.click(await screen.findByRole("button", { name: FINISH_SETUP }));
  const saved = screen.getByLabelText("Saved keys password");
  expect(saved).toHaveAttribute("type", "password");
  fireEvent.change(saved, { target: { value: "wrong key & password" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "new admin password" } });
  fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "new admin password" } });
  fireEvent.click(screen.getByRole("button", { name: "Create site" }));
  await screen.findByText("copy is ready.");
  expect(calls.find(call => call.path.endsWith("/owner"))?.body).toBe("adminPassword=new+admin+password&savedKeysPassword=wrong+key+%26+password");
  expect(screen.queryByLabelText("Saved keys password")).toBeNull();
  first.unmount();
  importScreen();
  const table = await screen.findByRole("table", { name: "Past imports" });
  await waitFor(() => expect(signedNotices(table)).toContain(omission));
  expect(signedNotices(table)).toContain("Saved keys were left out: incorrect password.");
}, 10000);

it.each([[true, false], [false, false], [false, true]])("allows owner setup without a saved keys password (bundle present: %s, matched: %s)", async (carriesKeys, matched) => {
  const calls = service({ carriesKeys, matched });
  importScreen();
  fireEvent.click(await screen.findByRole("button", { name: FINISH_SETUP }));
  // A copy of a site already here asks first whether to update that site or make a new one.
  if (matched) fireEvent.click(screen.getByRole("button", { name: "Make a new site" }));
  expect(Boolean(screen.queryByLabelText("Saved keys password"))).toBe(carriesKeys);
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "administrator" } });
  fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "administrator" } });
  fireEvent.click(screen.getByRole("button", { name: "Create site" }));
  await screen.findByText("copy is ready.");
  expect(calls.find(call => call.path.endsWith("/owner"))?.body).toBe("adminPassword=administrator");
}, 10000);

it("reads the new saved keys labels from the Sites dictionary in the admin's locale", async () => {
  service();
  render(<FetchQueryProvider><SiteExportTab t={key => sitesTranslator({ locale: "zh-CN", key })} useExport={({ t }) => useSiteExport({ port: defaultSiteTransferPort, t })} /></FetchQueryProvider>);
  expect(screen.queryByLabelText("包含已保存的密钥")).toBeNull();
}, 10000);
