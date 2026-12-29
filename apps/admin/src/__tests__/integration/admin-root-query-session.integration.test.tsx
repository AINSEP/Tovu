import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { mountAdminRoot } from "../../admin-root";
import { authenticatedAdminRequest } from "../../lib/admin-http/request";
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

function stubSessionAndTrash({ holdFirstTrash = false } = {}) {
  const first = { id: "first-admin", username: "first" };
  const second = { id: "second-admin", username: "second" };
  let signedIn: typeof first | null = first;
  let answerSecondTrash!: (response: Response) => void;
  const secondTrash = new Promise<Response>(resolve => { answerSecondTrash = resolve; });
  const readSecondTrash = vi.fn(() => secondTrash);
  let answerFirstTrash!: () => void;
  const readFirstTrash = vi.fn();
  const heldFirstTrash = new Promise<void>(resolve => { answerFirstTrash = resolve; });
  const firstTrash = {
    items: [{
      id: "trash-1", entityType: "post", entityId: "post-1", title: "First session draft",
      subtitle: null, actorPrincipalId: first.id, actorPluginId: null, actorUsername: first.username,
      trashedAt: "2026-10-01T00:00:00.000Z", purgeAfter: "2026-10-31T00:00:00.000Z", daysRemaining: 30,
    }],
    nextCursor: null, retentionDays: 30,
  };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(String(url), window.location.origin);
    if (pathname.endsWith("/auth/logout")) {
      signedIn = null;
      return Response.json({});
    }
    if (pathname.endsWith("/auth/login")) {
      expect(JSON.parse(String(init?.body))).toEqual({ username: second.username, password: "fixture-password" });
      signedIn = second;
      return Response.json({ user: second });
    }
    if (pathname.endsWith("/auth/me")) {
      return Response.json({ user: signedIn, effectivePermissions: ["content.read"] });
    }
    if (pathname.endsWith("/session-probe")) {
      return Response.json({ error: "unauthenticated", code: "UNAUTHENTICATED" }, { status: 401 });
    }
    if (pathname.endsWith("/trash")) {
      if (signedIn === first) {
        readFirstTrash();
        if (holdFirstTrash) await heldFirstTrash;
        return Response.json(firstTrash);
      }
      return readSecondTrash();
    }
    if (pathname.endsWith("/skills")) return Response.json({ skills: [] });
    if (pathname.endsWith("/assistant/execution-credential")) return Response.json({ data: { isSet: false } });
    return Response.json(appShellApiBody({ url: String(url) }));
  });
  vi.stubGlobal("EventSource", class { close() {} addEventListener() {} removeEventListener() {} });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const expireSession = async () => {
    signedIn = null;
    await authenticatedAdminRequest({ method: "GET", path: "/session-probe" }).catch(() => {});
  };
  return { readFirstTrash, answerFirstTrash, answerSecondTrash, readSecondTrash, expireSession };
}

async function mountTrash() {
  const host = document.body.appendChild(document.createElement("div"));
  window.history.replaceState(null, "", "/admin/trash");
  await act(async () => { root = mountAdminRoot({ element: host, createRoot, queryProvider: FetchQueryProvider }); });
  return userEvent.setup();
}

async function logOut(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Log out" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Log out" }));
}

async function signInAsSecond(user: ReturnType<typeof userEvent.setup>) {
  await user.clear(await screen.findByLabelText("Username"));
  await user.paste("second");
  await user.click(screen.getByLabelText("Password"));
  await user.paste("fixture-password");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("button", { name: "Log out" });
}

const emptyTrash = () => Response.json({ items: [], nextCursor: null, retentionDays: 30 });

async function expectOnlySecondTrash(
  { answerSecondTrash, readSecondTrash }: Pick<ReturnType<typeof stubSessionAndTrash>, "answerSecondTrash" | "readSecondTrash">,
) {
  await waitFor(() => expect(readSecondTrash).toHaveBeenCalledTimes(1));
  expect(screen.queryByText("First session draft")).not.toBeInTheDocument();
  await act(async () => { answerSecondTrash(emptyTrash()); });
  expect(await screen.findByText("The Trash is empty.")).toBeInTheDocument();
}

it("loads Trash into a fresh query cache after changing admin sessions", async () => {
  const server = stubSessionAndTrash();
  const user = await mountTrash();
  await screen.findByText("First session draft");

  await logOut(user);
  await signInAsSecond(user);
  await expectOnlySecondTrash(server);
});

it("starts the next user on an empty cache after the first session expires", async () => {
  const server = stubSessionAndTrash();
  const user = await mountTrash();
  await screen.findByText("First session draft");

  await act(server.expireSession);
  await signInAsSecond(user);
  await expectOnlySecondTrash(server);
});

it("keeps a read still in flight at sign-out out of the next user's cache", async () => {
  const server = stubSessionAndTrash({ holdFirstTrash: true });
  const user = await mountTrash();
  await waitFor(() => expect(server.readFirstTrash).toHaveBeenCalled());

  await logOut(user);
  await signInAsSecond(user);
  await act(async () => { server.answerFirstTrash(); });
  await expectOnlySecondTrash(server);
});
