import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { mountAdminRoot } from "../../admin-root";
import { appShellApiBody } from "../app-shell-api.fixture";
import { FetchQueryProvider } from "../fetch-query-provider.test-helper";

let root: Root | undefined;

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = undefined;
  document.body.replaceChildren();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

function stubSessionAndTrash() {
  const first = { id: "first-admin", username: "first" };
  const second = { id: "second-admin", username: "second" };
  let signedIn: typeof first | null = first;
  let answerSecondTrash!: (response: Response) => void;
  const secondTrash = new Promise<Response>(resolve => { answerSecondTrash = resolve; });
  const readSecondTrash = vi.fn(() => secondTrash);
  const firstTrash = {
    items: [{
      id: "trash-1", entityType: "post", entityId: "post-1", title: "First session draft",
      subtitle: null, actorPrincipalId: first.id, actorPluginId: null, actorUsername: first.username,
      trashedAt: "2026-10-01T00:00:00.000Z", purgeAfter: "2026-10-31T00:00:00.000Z", daysRemaining: 30,
    }],
    nextCursor: null, retentionDays: 30,
  };
  vi.stubGlobal("fetch", async (url: string) => {
    const { pathname } = new URL(String(url), window.location.origin);
    if (pathname.endsWith("/auth/logout")) {
      signedIn = null;
      return Response.json({});
    }
    if (pathname.endsWith("/auth/login")) {
      signedIn = second;
      return Response.json({ user: second });
    }
    if (pathname.endsWith("/auth/me")) {
      return Response.json({ user: signedIn, effectivePermissions: ["content.read"] });
    }
    if (pathname.endsWith("/trash")) {
      if (signedIn === first) return Response.json(firstTrash);
      return readSecondTrash();
    }
    if (pathname.endsWith("/skills")) return Response.json({ skills: [] });
    if (pathname.endsWith("/assistant/execution-credential")) return Response.json({ data: { isSet: false } });
    return Response.json(appShellApiBody({ url: String(url) }));
  });
  vi.stubGlobal("EventSource", class { close() {} addEventListener() {} removeEventListener() {} });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  return { answerSecondTrash, readSecondTrash };
}

it("loads Trash into a fresh query cache after changing admin sessions", async () => {
  const { answerSecondTrash, readSecondTrash } = stubSessionAndTrash();
  const host = document.body.appendChild(document.createElement("div"));
  window.history.replaceState(null, "", "/admin/trash");
  const user = userEvent.setup();
  await act(async () => { root = mountAdminRoot({ element: host, createRoot, queryProvider: FetchQueryProvider }); });
  await screen.findByText("First session draft");

  await user.click(screen.getByRole("button", { name: "Log out" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Log out" }));
  await user.clear(await screen.findByLabelText("Username"));
  await user.type(screen.getByLabelText("Username"), "second");
  await user.type(screen.getByLabelText("Password"), "fixture-password");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("button", { name: "Log out" });
  await waitFor(() => expect(readSecondTrash).toHaveBeenCalledTimes(1));
  expect(screen.queryByText("First session draft")).not.toBeInTheDocument();
  await act(async () => { answerSecondTrash(Response.json({ items: [], nextCursor: null, retentionDays: 30 })); });
  expect(await screen.findByText("The Trash is empty.")).toBeInTheDocument();
});
