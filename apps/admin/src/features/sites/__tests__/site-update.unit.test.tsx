import { describe, expect, it, vi } from "vitest";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { fireEvent, render, screen, waitFor, within } from "@/__tests__/render-with-jini-kits";
import { ApiError } from "@/lib/admin-http/request";
import { SiteImportTab } from "../SiteImportTab";
import { createFakeSiteTransferPort, type SiteCopyMatch, type SiteImport } from "../hooks/site-transfer-dependencies.hooks";
import { createFakeSiteUpdatePort, type SiteUpdatePort, type SiteUpdatePreview, type SiteUpdateRow } from "../hooks/site-update-port.hooks";
import { useSiteImport } from "../hooks/use-site-transfer.hooks";
import { useSiteUpdate } from "../hooks/use-site-update.hooks";

/** @file "Update my copy" on the Import tab, with the real hooks over in-memory ports. */

const t = (key: string): string => key;
const HERE: SiteCopyMatch = { siteId: "site-a", name: "Studio", current: true };

function row(id: string, state: SiteUpdateRow["state"], extra: Partial<SiteUpdateRow> = {}): SiteUpdateRow {
  return { entityType: "post", entityId: id, key: `post:${id}`, state, label: `Title ${id}`, reason: null, ...extra };
}
function preview(rows: SiteUpdateRow[], extra: Partial<SiteUpdatePreview> = {}): SiteUpdatePreview {
  return { rows, code: [], lastRun: null, ...extra };
}
const PLAN = { planId: "plan-1", planHash: "hash-1", details: { refused: false, rows: [{ entityType: "post", entityId: "n", outcome: "created", writes: true }] } };

/** A port whose whole run succeeds; the preview is empty once applied. */
function workingPort(rows: SiteUpdateRow[], overrides: Partial<SiteUpdatePort> = {}) {
  let applied = false;
  return createFakeSiteUpdatePort({
    preview: vi.fn(async () => preview(applied ? [] : rows)),
    stage: vi.fn(async () => ({ ...preview(rows), bundleId: "bundle-1" })),
    plan: vi.fn(async () => PLAN),
    confirm: vi.fn(async () => ({ confirmationToken: "token-1" })),
    execute: vi.fn(async () => { applied = true; return { runId: "run-1" }; }),
    readRun: vi.fn(async () => ({ id: "run-1", phase: "applied", report: { rows: PLAN.details.rows } })),
    trash: vi.fn(async () => ({ ok: true })),
    ...overrides,
  });
}

async function openChoice(update: SiteUpdatePort, matches: SiteCopyMatch[] = [HERE]) {
  const imported: SiteImport = { importId: "import-1", source: { url: "https://example.com/s/abc" }, newSiteName: "studio-2", state: "needs-owner", createdAt: "2026-12-31T11:00:00.000Z", matches, choices: ["update", "new"] };
  const port = createFakeSiteTransferPort({ listImports: async () => ({ imports: [] }), startImport: async () => imported } as Parameters<typeof createFakeSiteTransferPort>[0]);
  render(
    <FetchQueryProvider>
      <SiteImportTab t={t} canMakeSites useImport={({ t: tr }) => useSiteImport({ port, t: tr })}
        useLiveSite={() => ({ creating: false, error: null, start: async () => {} })}
        useUpdate={({ importId, t: tr }) => useSiteUpdate({ port: update, importId, t: tr })} />
    </FetchQueryProvider>,
  );
  fireEvent.change(screen.getByLabelText("Share link"), { target: { value: "https://example.com/s/abc" } });
  fireEvent.click(screen.getByRole("button", { name: "Import as a new site" }));
  await screen.findByText("You already have a copy of this site");
}
async function openReview(update: SiteUpdatePort) {
  await openChoice(update);
  fireEvent.click(screen.getByRole("button", { name: "Update my copy" }));
  await waitFor(() => expect(screen.queryByText("Comparing the two copies…")).toBeNull());
}
async function applyAndConfirm() {
  fireEvent.click(screen.getByRole("button", { name: "Apply updates" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply updates" }));
}

describe("choosing between updating and a new site", () => {
  it("asks before the password step and continues to it for a new site", async () => {
    await openChoice(workingPort([]));
    expect(screen.queryByText("Choose a password for {name}".replace("{name}", "studio-2"))).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Make a new site" }));
    expect(await screen.findByText("Choose a password for studio-2")).toBeTruthy();
  });

  it("offers no update when the copy belongs to another site, and names that site", async () => {
    await openChoice(workingPort([]), [{ siteId: "site-a", name: "Bakery" }]);
    expect(screen.queryByRole("button", { name: "Update my copy" })).toBeNull();
    expect(screen.getByText("To update Bakery, open it and import this file there.")).toBeTruthy();
  });
});

describe("reviewing and applying", () => {
  it("keeps the owner's version by default and sends only the conflicts given to the other copy", async () => {
    const port = workingPort([row("n", "new"), row("c1", "conflict"), row("c2", "conflict")]);
    await openReview(port);
    const second = screen.getByRole("radiogroup", { name: "Title c2" });
    expect((within(second).getByLabelText("Keep mine") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(second).getByLabelText("Use theirs"));
    await applyAndConfirm();
    expect(await screen.findByText("Your copy is updated. Items changed: 1.")).toBeTruthy();
    const selection = { bundleId: "bundle-1", overwriteEntityKeys: ["post:c2"] };
    expect(port.plan).toHaveBeenCalledWith(selection);
    expect(port.confirm).toHaveBeenCalledWith({ planId: "plan-1", planHash: "hash-1" });
    expect(port.execute).toHaveBeenCalledWith({ ...selection, confirmationToken: "token-1" });
  });

  it("changes nothing when the dialog is cancelled", async () => {
    const port = workingPort([row("n", "new")]);
    await openReview(port);
    fireEvent.click(screen.getByRole("button", { name: "Apply updates" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Apply updates" }) as HTMLButtonElement).disabled).toBe(false));
    expect(port.confirm).not.toHaveBeenCalled();
    expect(port.execute).not.toHaveBeenCalled();
  });

  it("shows a changed comparison again before asking", async () => {
    const port = workingPort([row("n", "new")], { stage: async () => ({ ...preview([row("n", "new"), row("later", "there")]), bundleId: "bundle-1" }) });
    await openReview(port);
    fireEvent.click(screen.getByRole("button", { name: "Apply updates" }));
    expect(await screen.findByText("The differences changed. Check them again before you apply.")).toBeTruthy();
    expect(screen.getByText("Title later")).toBeTruthy();
    expect(port.plan).not.toHaveBeenCalled();
  });

  it("stops on a refused plan", async () => {
    const port = workingPort([row("n", "new")], { plan: async () => ({ ...PLAN, details: { refused: true, rows: [] } }) });
    await openReview(port);
    fireEvent.click(screen.getByRole("button", { name: "Apply updates" }));
    expect((await screen.findByRole("alert")).textContent).toContain("nothing was changed");
    expect(port.confirm).not.toHaveBeenCalled();
  });

  it("compares again and never retries when the reply to a write is lost", async () => {
    const execute = vi.fn(async () => { throw new TypeError("network"); });
    const port = workingPort([row("n", "new")], { execute });
    await openReview(port);
    await applyAndConfirm();
    expect((await screen.findByRole("alert")).textContent).toContain("Some changes may already be saved.");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(port.preview).toHaveBeenCalledTimes(2);
  });

  it("offers no Apply when only the owner's own changes differ", async () => {
    await openReview(workingPort([row("h", "here"), row("u", "unchanged")]));
    expect(screen.getByText("Your copy is up to date")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Apply updates" })).toBeNull();
  });

  it("explains a file that belongs to another site", async () => {
    await openReview(createFakeSiteUpdatePort({ preview: async () => { throw new ApiError({ message: "mismatch", status: 409 }, { code: "COPY_MISMATCH" }); } }));
    expect((await screen.findByRole("alert")).textContent).toBe("This file isn't a copy of this site. Open the site it belongs to and import it there.");
  });
});

describe("items the other copy removed", () => {
  const trash = { input: { entityType: "post", entityId: "r" } };

  it("stay until the owner accepts the Trash dialog", async () => {
    const port = workingPort([row("r", "removed", { label: null, trash }), row("s", "removed", { entityType: "site-setting", label: null })]);
    await openReview(port);
    // A kind without a Trash gets no button.
    expect(screen.getAllByRole("button", { name: /^Move to Trash/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash Post r" }));
    const dialog = await screen.findByRole("dialog");
    expect(port.trash).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Move to Trash" }));
    expect(await screen.findByText("Moved to Trash")).toBeTruthy();
    expect(port.trash).toHaveBeenCalledWith(trash.input);
  });

  it("keep their button and show why when the move fails", async () => {
    await openReview(workingPort([row("r", "removed", { label: null, trash })], { trash: async () => { throw new ApiError({ message: "Try again.", status: 500 }); } }));
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash Post r" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Move to Trash" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Moved to Trash")).toBeNull();
  });
});

describe("items that can't be updated", () => {
  it("say why without row IDs or the server's internal words", async () => {
    await openReview(workingPort([
      row("a", "blocked", { reason: "post 'a' is in the trash at this destination — restore it before publishing over it, or publishing would resurrect it as live content" }),
      row("b", "blocked", { reason: "slug 'menu' is already held by a different post at this destination" }),
      row("c", "blocked", { reason: "A reason this screen has never seen." }),
    ]));
    expect(screen.getByText("It's in your Trash. Restore it, then check again.")).toBeTruthy();
    expect(screen.getByText("Another item on your site already uses this name.")).toBeTruthy();
    expect(screen.getByText("A reason this screen has never seen.")).toBeTruthy();
    expect(screen.queryByText(/destination/)).toBeNull();
  });
});
