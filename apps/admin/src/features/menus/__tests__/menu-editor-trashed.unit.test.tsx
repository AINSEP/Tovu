import { act, cleanup, fireEvent, render, screen, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publishContentRefresh, resetContentRefreshBus } from "@jini-ai/admin/shell/lib/content-refresh-bus";

import { MenuEditor } from "../menu-editor-panel";
import { useWiredMenuEditor } from "../hooks/use-menu-editor.hooks";

/**
 * @file The open menu is moved to Trash by someone else (the assistant). The server then answers its
 * GET with 404; the editor used to keep showing it as live. Real wired hook and bus, `fetch` faked.
 */

const MENU = {
  menu: { id: "m1", title: "Main Menu", slug: "main-menu", version: 1, items: [{ id: "home", label: "Home", target: { kind: "url", href: "/" } }] },
};
const NOTICE = /This was moved to Trash or deleted/;

let trashed = false;
let menuReads = 0;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  trashed = false;
  menuReads = 0;
  window.history.replaceState(null, "", "/admin/menus/m1");
  vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/settings/effective")) return Promise.resolve(json({ data: [] }));
    if (!url.includes("/menus/m1")) return Promise.resolve(json({ posts: [] }));
    menuReads += 1;
    return Promise.resolve(trashed ? json({ error: "menu not found" }, 404) : json(MENU));
  });
});

afterEach(() => {
  cleanup();
  resetContentRefreshBus();
  vi.unstubAllGlobals();
});

async function openEditorThenTrash({ edit }: { edit: boolean }): Promise<void> {
  render(<MenuEditor menuId="m1" useMenuEditorHook={useWiredMenuEditor} />);
  const title = await screen.findByDisplayValue("Main Menu");
  if (edit) fireEvent.change(title, { target: { value: "My unsaved title" } });
  trashed = true;
  act(() => publishContentRefresh());
}

describe("menu editor when the open menu is trashed elsewhere", () => {
  it("goes back to the menus list when there is nothing unsaved", async () => {
    await openEditorThenTrash({ edit: false });
    await waitFor(() => expect(window.location.pathname).toBe("/admin/menus"));
  });

  it("stays, keeps the unsaved edits and says why", async () => {
    await openEditorThenTrash({ edit: true });
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    expect(screen.getByDisplayValue("My unsaved title")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/admin/menus/m1");
  });

  it("leaves an editor whose menu is still there alone", async () => {
    render(<MenuEditor menuId="m1" useMenuEditorHook={useWiredMenuEditor} />);
    await screen.findByDisplayValue("Main Menu");
    const before = menuReads;
    act(() => publishContentRefresh());
    await waitFor(() => expect(menuReads).toBeGreaterThan(before));
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/admin/menus/m1");
  });
});
