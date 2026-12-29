import { act, render, renderHook, screen, waitFor, within } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setPublishToLiveAvailable } from "../../publish-content/hooks/publish-availability.store";
import { closePublishRequest, usePublishRequest } from "../../publish-content/hooks/publish-request.store";
import { Dashboard } from "..";

/**
 * @file The host-bound `Dashboard` (`../index.ts`: this app's API clients, locale, publish stores and
 * routes wired into `@jini-ai/admin`'s screen), end to end through a mocked `fetch`. Pins the audit's exec-summary finding #5 (`ADS-memory/reports/audits/
 * 20260801-admin-adversarial-ux-audit.md`): the original two `useEffect` fetches had no `.catch()`,
 * so a rejection left a stat card reading "…" forever with no indication anything was wrong. The
 * screen now makes 5 independent fetches (posts, pages, media, comments, presentation), each owning
 * its own error slot, and a failure on one endpoint must never blank or freeze a card fed by a
 * different one.
 *
 * The mocked `fetch` below routes on the request URL (`routeFetch`) rather than call order/count —
 * the previous version of this file chained `mockResolvedValueOnce` calls tied to exactly 2 fetches
 * in a fixed order, which silently mis-asserted the moment a 3rd fetch was added. Routing on URL
 * keeps every assertion tied to *which endpoint* produced what, not *which fetch happened Nth*, so
 * this suite survives further additions to the screen's data sources. Follows the RTL harness
 * `Plugins.unit.test.tsx` established for this package (mocked global `fetch`, no server).
 *
 * Fixed defect, now pinned below (`both posts and pages failing`): `recent` (the state backing the
 * "Recently updated" panel) is only ever moved off its initial `null` from a `.then()`, so if
 * `listPosts` AND `listPages` both reject, nothing would move it — the panel would be stuck reading
 * "Loading…" forever with no error indication, the same defect class exec-summary #5 fixed for the
 * stat cards. `Dashboard.tsx` now renders an alert (`recent === null && posts.error && pages.error`)
 * instead, derived from the two existing stat errors rather than a third error slot of its own (the
 * panel has no fetch to independently fail). This was caught during the first pass of this file and
 * reported rather than silently tested around or fixed in place — see the coordinator's fix commit
 * for the rationale in full.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** An endpoint the server refused with its own reason. A plain network rejection is redacted to the
 *  card's fallback copy by `describeApiError` (owner decision 2026-11-28), so a distinct reason per
 *  card must come from a server `ApiError` body. */
function rejected(message: string): () => Promise<Response> {
  return () => Promise.resolve(jsonResponse({ error: message }, 500));
}

/** Routes a mocked `fetch` call to a handler keyed by a distinguishing substring of the request
 *  URL (the admin API's 5 dashboard endpoints never share a substring, so first-match is safe). A
 *  URL with no matching route rejects loudly instead of hanging the test on an unresolved promise. */
function routeFetch(routes: Record<string, () => Promise<Response>>) {
  return (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const entry = Object.entries(routes).find(([key]) => url.includes(key));
    if (!entry) return Promise.reject(new Error(`Dashboard test: no mocked route for ${url}`));
    return entry[1]();
  };
}

/** Finds a `.jini-dash-stat` card by its visible label, so assertions can be scoped with `within(...)`
 *  instead of matching on ambiguous values (e.g. both the Pages and Media cards can read "2"). */
function statCard(container: HTMLElement, label: string): HTMLElement {
  const labelEl = Array.from(container.querySelectorAll(".jini-dash-stat-label")).find((el) => el.textContent === label);
  if (!labelEl) throw new Error(`no stat card labeled "${label}"`);
  const card = labelEl.closest(".jini-dash-stat");
  if (!card) throw new Error(`stat label "${label}" has no .jini-dash-stat ancestor`);
  return card as HTMLElement;
}

function activityTitles(container: HTMLElement): (string | null)[] {
  return Array.from(container.querySelectorAll(".jini-dash-activity-title")).map((el) => el.textContent);
}

const POSTS_RESPONSE = {
  posts: [
    { post: { id: "post-1", slug: "post-one", kind: "post", title: "Post One", status: "published", updatedAt: "2026-07-30T09:00:00.000Z" } },
    { post: { id: "post-2", slug: "post-two", kind: "post", title: "Post Two", status: "published", updatedAt: "2026-07-27T09:00:00.000Z" } },
    { post: { id: "post-3", slug: "post-three", kind: "post", title: "Post Three", status: "draft", updatedAt: "2026-07-26T09:00:00.000Z" } },
  ],
};
const PAGES_RESPONSE = {
  posts: [
    { post: { id: "page-1", kind: "page", title: "Page One", status: "draft", updatedAt: "2026-07-31T09:00:00.000Z" } },
    { post: { id: "page-2", kind: "page", title: "Page Two", status: "draft", updatedAt: "2026-07-28T09:00:00.000Z" } },
  ],
};
// Interleaved with posts by design: proves the merge sorts across both sources, not just within one.
const MERGED_TITLES = ["Page One", "Post One", "Page Two", "Post Two", "Post Three"];

const MEDIA_RESPONSE = { media: [{ status: "active" }, { status: "active" }, { status: "trashed" }] };
const COMMENTS_RESPONSE = { items: [{}, {}, {}, {}], nextCursor: null };
const COMMENTS_RESPONSE_EMPTY = { items: [], nextCursor: null };
const PRESENTATION_RESPONSE = { settings: { activeThemeId: "editorial" }, availableThemeIds: ["editorial"] };

/** Every endpoint succeeding. Individual tests override one key at a time (`{ ...successRoutes(),
 *  "/posts": rejected(...) }`) rather than rebuilding all 5 routes per scenario. */
function successRoutes(): Record<string, () => Promise<Response>> {
  return {
    "/posts": () => Promise.resolve(jsonResponse(POSTS_RESPONSE)),
    "/pages": () => Promise.resolve(jsonResponse(PAGES_RESPONSE)),
    "/media": () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)),
    "/comments/queue": () => Promise.resolve(jsonResponse(COMMENTS_RESPONSE)),
    "/presentation": () => Promise.resolve(jsonResponse(PRESENTATION_RESPONSE)),
    // Default false so every pre-existing test in this file (none of which are about the
    // password-banner plan) keeps rendering with no banner, unchanged.
    "password-status": () => Promise.resolve(jsonResponse({ usesDefaultPassword: false })),
    // The banner's port pairs the status with the caller's id (per-user Dismiss). Listed after
    // "password-status" because `routeFetch` matches by substring in insertion order.
    "/auth/me": () => Promise.resolve(jsonResponse({ user: { id: "dash-test-user" } })),
    // Default "active" (the normal, no-banner case) so every pre-existing test in this file (none
    // of which are about the site-key plan) keeps rendering with no site-key banner, unchanged.
    "system/site-key": () =>
      Promise.resolve(jsonResponse({ active: true, source: "file", keyFilePath: "/x", runtimeMode: "local", state: "active" })),
  };
}

let locale = "en";
let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

beforeEach(() => {
  locale = "en";
  fetchMock = vi.fn();
  // `useWiredDashboard` also calls `useAdminLocale()` (real `fetch`, not this hook's own concern),
  // which would otherwise consume one of this file's strictly-ordered `mockResolvedValueOnce`
  // slots and shift every later assertion by one call. Routed to a fixed default-locale response
  // outside `fetchMock`'s own call queue — same interceptor pattern `Members.unit.test.tsx` uses.
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (String(url).includes("/settings/effective") && String(url).includes("namespace=core.language")) {
      return Promise.resolve(
        new Response(JSON.stringify({ data: [{ key: "locale", value: locale }] }), { status: 200, headers: { "content-type": "application/json" } }),
      );
    }
    return fetchMock(url, init);
  });
});

afterEach(() => {
  setPublishToLiveAvailable({ next: true });
  vi.unstubAllGlobals();
});

it.each([false, true])("Publish All availability follows the live-site flag %s", async (available) => {
  fetchMock.mockImplementation(routeFetch(successRoutes()));
  setPublishToLiveAvailable({ next: available });
  render(<Dashboard />);
  await screen.findByText("editorial");
  if (available) expect(screen.getByRole("button", { name: "Publish All" })).toBeInTheDocument();
  else expect(screen.queryByRole("button", { name: "Publish All" })).not.toBeInTheDocument();
});

// Owner 2026-10-06: one row, Publish All LEFT of View site — DOM order is what the flex row renders.
it("puts Publish All before View site in the header actions row", async () => {
  fetchMock.mockImplementation(routeFetch(successRoutes()));
  render(<Dashboard />);
  await screen.findByText("editorial");
  const publish = screen.getByRole("button", { name: "Publish All" });
  const viewSite = screen.getByRole("link", { name: "View site ↗" });
  expect(publish.parentElement).toBe(viewSite.parentElement);
  expect(publish.compareDocumentPosition(viewSite) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("renders every stat card's real value and the merged, sorted activity panel when all 5 fetches succeed", async () => {
  fetchMock.mockImplementation(routeFetch(successRoutes()));

  const { container } = render(<Dashboard />);

  const postsCard = statCard(container, "Posts");
  expect(await within(postsCard).findByText("3")).toBeInTheDocument();
  expect(within(postsCard).getByText(/2 published/)).toBeInTheDocument();

  const pagesCard = statCard(container, "Pages");
  expect(await within(pagesCard).findByText("2")).toBeInTheDocument();
  expect(within(pagesCard).getByText(/2 drafts/)).toBeInTheDocument();

  const mediaCard = statCard(container, "Media");
  expect(await within(mediaCard).findByText("2")).toBeInTheDocument();
  expect(within(mediaCard).getByText("items in the library")).toBeInTheDocument();

  const commentsCard = statCard(container, "Comments");
  expect(await within(commentsCard).findByText("4")).toBeInTheDocument();
  expect(within(commentsCard).getByText(/awaiting moderation/)).toBeInTheDocument();
  const queueCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes("/comments/queue"));
  expect(queueCalls).toHaveLength(1);
  expect(new URL(String(queueCalls[0][0]), "http://localhost").searchParams.get("status")).toBe("pending");

  expect(await screen.findByText("editorial")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByText("…")).not.toBeInTheDocument();
  expect(container.querySelectorAll(".jini-dash-is-error")).toHaveLength(0);

  await waitFor(() => expect(activityTitles(container)).toEqual(MERGED_TITLES));
});

it("renders the stat meta lines in the operator's Spanish locale", async () => {
  locale = "es";
  fetchMock.mockImplementation(routeFetch(successRoutes()));
  render(<Dashboard />);

  expect(await screen.findByText("2 publicados")).toBeInTheDocument();
  expect(screen.getByText("2 borradores")).toBeInTheDocument();
  expect(screen.getByText("esperando moderación")).toBeInTheDocument();
});

/**
 * The panel merges posts AND pages and labels each row with its own `kind`, but every row used to
 * href `/admin/posts/:id` — so a row plainly labelled "page" opened the post editor with a page id,
 * which the kind-guarded detail route 404s on. Pages point at the Pages list rather than a page
 * editor because `panels.tsx` gives the `pages` panel no detail view; see `activityRowHref`.
 */
it("links post rows to the post editor and page rows to the Pages list, not to a post editor that would 404", async () => {
  fetchMock.mockImplementation(routeFetch(successRoutes()));

  const { container } = render(<Dashboard />);
  await waitFor(() => expect(activityTitles(container)).toEqual(MERGED_TITLES));

  const hrefFor = (title: string) =>
    Array.from(container.querySelectorAll<HTMLAnchorElement>(".jini-dash-activity-title"))
      .find((el) => el.textContent === title)
      ?.getAttribute("href");

  // readable-slugs S6a: activityRowHref now reads the post's slug, not its id.
  expect(hrefFor("Post One")).toBe("/admin/posts/post-one");
  expect(hrefFor("Page One")).toBe("/admin/pages");
  expect(hrefFor("Page Two")).toBe("/admin/pages");
  // No page id may appear under /admin/posts/ — that is the exact shape of the original defect.
  const hrefs = Array.from(container.querySelectorAll<HTMLAnchorElement>(".jini-dash-activity-title")).map((el) =>
    el.getAttribute("href"),
  );
  expect(hrefs.some((href) => href?.startsWith("/admin/posts/page-"))).toBe(false);
});

it("shows 'nothing to review' instead of 'awaiting moderation' when the comments queue is empty", async () => {
  fetchMock.mockImplementation(
    routeFetch({ ...successRoutes(), "/comments/queue": () => Promise.resolve(jsonResponse(COMMENTS_RESPONSE_EMPTY)) })
  );

  const { container } = render(<Dashboard />);
  const commentsCard = statCard(container, "Comments");
  expect(await within(commentsCard).findByText("0")).toBeInTheDocument();
  expect(within(commentsCard).getByText("nothing to review")).toBeInTheDocument();
});

describe("a single failing endpoint shows its own reason and stops reading '…', without blanking the cards fed by endpoints that succeeded", () => {
  it("posts failing", async () => {
    fetchMock.mockImplementation(routeFetch({ ...successRoutes(), "/posts": rejected("posts network down") }));
    const { container } = render(<Dashboard />);

    const postsCard = statCard(container, "Posts");
    expect(await within(postsCard).findByText("posts network down")).toBeInTheDocument();
    expect(within(postsCard).getByText("—")).toBeInTheDocument();
    expect(within(postsCard).queryByText("…")).not.toBeInTheDocument();

    expect(await within(statCard(container, "Pages")).findByText("2")).toBeInTheDocument();
    expect(await within(statCard(container, "Media")).findByText("2")).toBeInTheDocument();
    expect(await within(statCard(container, "Comments")).findByText("4")).toBeInTheDocument();
    expect(await screen.findByText("editorial")).toBeInTheDocument();

    // Only pages' rows can contribute — posts never reached the merge. A single failing source is
    // NOT the both-failed case below, so the panel must still render rows, not the new alert state.
    await waitFor(() => expect(activityTitles(container)).toEqual(["Page One", "Page Two"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("pages failing", async () => {
    fetchMock.mockImplementation(routeFetch({ ...successRoutes(), "/pages": rejected("pages network down") }));
    const { container } = render(<Dashboard />);

    const pagesCard = statCard(container, "Pages");
    expect(await within(pagesCard).findByText("pages network down")).toBeInTheDocument();
    expect(within(pagesCard).getByText("—")).toBeInTheDocument();

    expect(await within(statCard(container, "Posts")).findByText("3")).toBeInTheDocument();
    expect(await within(statCard(container, "Media")).findByText("2")).toBeInTheDocument();
    expect(await within(statCard(container, "Comments")).findByText("4")).toBeInTheDocument();
    expect(await screen.findByText("editorial")).toBeInTheDocument();

    // Posts alone still succeeded, so the panel must render its rows, not the both-failed alert.
    await waitFor(() => expect(activityTitles(container)).toEqual(["Post One", "Post Two", "Post Three"]));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("media failing", async () => {
    fetchMock.mockImplementation(routeFetch({ ...successRoutes(), "/media": rejected("media network down") }));
    const { container } = render(<Dashboard />);

    const mediaCard = statCard(container, "Media");
    expect(await within(mediaCard).findByText("media network down")).toBeInTheDocument();
    expect(within(mediaCard).getByText("—")).toBeInTheDocument();

    expect(await within(statCard(container, "Posts")).findByText("3")).toBeInTheDocument();
    expect(await within(statCard(container, "Pages")).findByText("2")).toBeInTheDocument();
    expect(await within(statCard(container, "Comments")).findByText("4")).toBeInTheDocument();
    expect(await screen.findByText("editorial")).toBeInTheDocument();
  });

  it("comments failing", async () => {
    fetchMock.mockImplementation(routeFetch({ ...successRoutes(), "/comments/queue": rejected("comments network down") }));
    const { container } = render(<Dashboard />);

    const commentsCard = statCard(container, "Comments");
    expect(await within(commentsCard).findByText("comments network down")).toBeInTheDocument();
    expect(within(commentsCard).getByText("—")).toBeInTheDocument();

    expect(await within(statCard(container, "Posts")).findByText("3")).toBeInTheDocument();
    expect(await within(statCard(container, "Pages")).findByText("2")).toBeInTheDocument();
    expect(await within(statCard(container, "Media")).findByText("2")).toBeInTheDocument();
    expect(await screen.findByText("editorial")).toBeInTheDocument();
  });

  it("presentation failing shows an alert on the Appearance panel without marking any stat card as failed", async () => {
    fetchMock.mockImplementation(routeFetch({ ...successRoutes(), "/presentation": rejected("theme service down") }));
    const { container } = render(<Dashboard />);

    expect(await screen.findByRole("alert")).toHaveTextContent("theme service down");

    expect(await within(statCard(container, "Posts")).findByText("3")).toBeInTheDocument();
    expect(await within(statCard(container, "Pages")).findByText("2")).toBeInTheDocument();
    expect(await within(statCard(container, "Media")).findByText("2")).toBeInTheDocument();
    expect(await within(statCard(container, "Comments")).findByText("4")).toBeInTheDocument();
    expect(container.querySelectorAll(".jini-dash-stat-value.jini-dash-is-error")).toHaveLength(0);
  });
});

it("a network failure shows the card's own fallback copy, never the raw error text", async () => {
  fetchMock.mockImplementation(routeFetch({ ...successRoutes(), "/posts": () => Promise.reject(new Error("socket hang up at 10.0.0.7")) }));
  const { container } = render(<Dashboard />);

  const postsCard = statCard(container, "Posts");
  expect(await within(postsCard).findByText("failed to load posts")).toBeInTheDocument();
  expect(container.textContent).not.toContain("socket hang up");
  expect(await within(statCard(container, "Pages")).findByText("2")).toBeInTheDocument();
});

it("shows an independent error reason on every card when all 5 fetches fail simultaneously", async () => {
  fetchMock.mockImplementation(
    routeFetch({
      "/posts": rejected("posts failed"),
      "/pages": rejected("pages failed"),
      "/media": rejected("media failed"),
      "/comments/queue": rejected("comments failed"),
      "/presentation": rejected("presentation failed"),
    })
  );

  const { container } = render(<Dashboard />);

  expect(await screen.findByText("posts failed")).toBeInTheDocument();
  expect(screen.getByText("pages failed")).toBeInTheDocument();
  expect(screen.getByText("media failed")).toBeInTheDocument();
  expect(screen.getByText("comments failed")).toBeInTheDocument();
  expect(screen.getByText("presentation failed")).toBeInTheDocument();

  expect(screen.queryByText("…")).not.toBeInTheDocument();
  expect(container.querySelectorAll(".jini-dash-stat-value.jini-dash-is-error")).toHaveLength(4); // posts, pages, media, comments

  // Posts and pages are both among the 5 failures here, so the activity panel must show its own
  // error state too, not sit stuck on "Loading…" (see the dedicated describe block below).
  expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
});

describe("both posts and pages failing — the activity panel's own error state", () => {
  it("shows an alert instead of 'Loading…' forever, while unrelated cards keep their real values", async () => {
    fetchMock.mockImplementation(
      routeFetch({ ...successRoutes(), "/posts": rejected("posts failed"), "/pages": rejected("pages failed") })
    );

    const { container } = render(<Dashboard />);

    const panel = screen.getByText("Recently updated").closest(".jini-dash-panel") as HTMLElement;
    // The card is a collapsed-by-default accordion; its body (and the alert in it) is `hidden`.
    await userEvent.click(within(panel).getByRole("button", { name: "Recently updated" }));
    const alert = await within(panel).findByRole("alert");
    expect(alert).toHaveTextContent("Could not load recent activity.");
    expect(alert).toHaveTextContent("posts failed");
    expect(within(panel).queryByText("Loading…")).not.toBeInTheDocument();

    // Media, comments, and the theme panel have no relation to posts/pages — still real values.
    expect(await within(statCard(container, "Media")).findByText("2")).toBeInTheDocument();
    expect(await within(statCard(container, "Comments")).findByText("4")).toBeInTheDocument();
    expect(await screen.findByText("editorial")).toBeInTheDocument();
  });
});

it("dedupes a row that appears in both the posts and pages responses by id", async () => {
  const sharedRow = { id: "shared-1", kind: "post", title: "Shared Row", status: "published", updatedAt: "2026-07-29T09:00:00.000Z" };
  fetchMock.mockImplementation(
    routeFetch({
      ...successRoutes(),
      "/posts": () => Promise.resolve(jsonResponse({ posts: [{ post: sharedRow }] })),
      "/pages": () => Promise.resolve(jsonResponse({ posts: [{ post: sharedRow }] })),
    })
  );

  const { container } = render(<Dashboard />);
  await waitFor(() => expect(activityTitles(container)).toEqual(["Shared Row"]));
});

describe("the activity panel's merge is correct regardless of which of posts/pages resolves first", () => {
  it("pages resolves first, posts resolves later", async () => {
    let resolvePosts!: (r: Response) => void;
    const postsPromise = new Promise<Response>((resolve) => {
      resolvePosts = resolve;
    });

    fetchMock.mockImplementation(routeFetch({ ...successRoutes(), "/posts": () => postsPromise }));
    const { container } = render(<Dashboard />);

    // Pages already resolved; posts is still pending, so only pages' rows are in the merge so far.
    await waitFor(() => expect(activityTitles(container)).toEqual(["Page One", "Page Two"]));

    resolvePosts(jsonResponse(POSTS_RESPONSE));

    await waitFor(() => expect(activityTitles(container)).toEqual(MERGED_TITLES));
  });

  it("posts resolves first, pages resolves later", async () => {
    let resolvePages!: (r: Response) => void;
    const pagesPromise = new Promise<Response>((resolve) => {
      resolvePages = resolve;
    });

    fetchMock.mockImplementation(routeFetch({ ...successRoutes(), "/pages": () => pagesPromise }));
    const { container } = render(<Dashboard />);

    await waitFor(() => expect(activityTitles(container)).toEqual(["Post One", "Post Two", "Post Three"]));

    resolvePages(jsonResponse(PAGES_RESPONSE));

    await waitFor(() => expect(activityTitles(container)).toEqual(MERGED_TITLES));
  });
});

describe("default-password banner (password-banner plan, 2026-09-24, Slice 3)", () => {
  afterEach(() => {
    localStorage.removeItem("tovu.admin.default-password-banner.dismissed");
  });

  it("shows no password reminder after the owner's password status settles as non-default", async () => {
    let settle!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { settle = resolve; });
    const status = vi.fn(() => pending);
    fetchMock.mockImplementation(routeFetch({ ...successRoutes(), "password-status": status }));
    render(<Dashboard />);

    await waitFor(() => expect(status).toHaveBeenCalledOnce());
    await act(async () => {
      settle(jsonResponse({ usesDefaultPassword: false }));
      await pending;
    });
    expect(screen.queryByRole("link", { name: "Change password" })).not.toBeInTheDocument();
  });

  it("the Change password link's href is the /admin/users/change-password deep link", async () => {
    fetchMock.mockImplementation(
      routeFetch({ ...successRoutes(), "password-status": () => Promise.resolve(jsonResponse({ usesDefaultPassword: true })) }),
    );
    render(<Dashboard />);

    const link = await screen.findByRole("link", { name: "Change password" });
    expect(link).toHaveAttribute("href", "/admin/users/change-password");
    await userEvent.setup().click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("link", { name: "Change password" })).not.toBeInTheDocument();
    expect(screen.queryByText("It is recommended to change your password before deploying")).not.toBeInTheDocument();
    expect(localStorage.getItem("tovu.admin.default-password-banner.dismissed")).toBe("dash-test-user");
  });
});

describe("site key banner (site-key plan §A.6)", () => {
  it.each([undefined, "missing", "active"])("renders no site-key banner after the %s state settles", async (state) => {
    let resolveStatus!: (response: Response) => void;
    const statusResponse = new Promise<Response>((resolve) => { resolveStatus = resolve; });
    fetchMock.mockImplementation(routeFetch({ ...successRoutes(), "system/site-key": () => statusResponse }));
    const { container } = render(<Dashboard />);
    await screen.findByText("editorial");

    await act(async () => {
      resolveStatus(jsonResponse({ active: state === "active", source: "file", keyFilePath: "/x", runtimeMode: "local", state }));
      await statusResponse;
    });
    expect(container.querySelector(".jini-dash-site-key-banner")).toBeNull();
    expect(screen.queryByText(/site key|site's key/i)).not.toBeInTheDocument();
  });

  it("shows a banner when the status route reports mismatch", async () => {
    fetchMock.mockImplementation(
      routeFetch({
        ...successRoutes(),
        "system/site-key": () =>
          Promise.resolve(jsonResponse({ active: true, source: "file", keyFilePath: "/x", runtimeMode: "local", state: "mismatch" })),
      }),
    );
    render(<Dashboard />);

    expect(await screen.findByText(/site's key doesn't match/i)).toBeInTheDocument();
  });
});

it("shows no manual-send (publish backstop) section even when publish to live is available", async () => {
  // Owner 2026-10-05: "Advanced: send by hand" confused admins and had no use case; the assistant
  // owns that job now, so the dashboard must not mount the section at all.
  // The server still answers the backstop routes, so the section would render if it were mounted.
  fetchMock.mockImplementation(routeFetch({
    ...successRoutes(),
    "/backstop/status": () => Promise.resolve(jsonResponse({ allowed: true, installed: true })),
    "/publish-content/peers": () => Promise.resolve(jsonResponse({ peers: [{ id: "live", label: "Live", baseUrl: "https://live.example", remoteWorkspaceId: "ws-live" }] })),
    "/backstop/gaps": () => Promise.resolve(jsonResponse({ gaps: [] })),
  }));
  setPublishToLiveAvailable({ next: true });
  const { container } = render(<Dashboard />);
  expect(await screen.findByText("Recently updated")).toBeInTheDocument();
  await waitFor(() => expect(within(statCard(container, "Posts")).getByText("3")).toBeInTheDocument());
  expect(screen.queryByRole("button", { name: "Advanced: send by hand" })).not.toBeInTheDocument();
  expect(container.querySelector(".publish-backstop")).toBeNull();
});

describe("Recently updated accordion (owner 2026-10-13)", () => {
  beforeEach(() => localStorage.removeItem("tovu.admin.dashboard.recent-activity.open"));

  it("renders collapsed by default, expands on click, and keeps the All posts link", async () => {
    fetchMock.mockImplementation(routeFetch(successRoutes()));
    const { container } = render(<Dashboard />);

    const toggle = screen.getByRole("button", { name: "Recently updated" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const body = container.querySelector(`#${CSS.escape(toggle.getAttribute("aria-controls") ?? "")}`) as HTMLElement;
    expect(body).not.toBeNull();
    expect(body.hidden).toBe(true);
    expect(toggle.closest(".jini-dash-panel")).toHaveClass("jini-dash-is-collapsed");
    expect(screen.getByRole("link", { name: "All posts" })).toHaveAttribute("href", "/admin/posts");

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(body.hidden).toBe(false);
    await waitFor(() => expect(activityTitles(body)).toEqual(MERGED_TITLES));
    expect(localStorage.getItem("tovu.admin.dashboard.recent-activity.open")).toBe("1");
  });

  it("opens expanded when the stored state says so", () => {
    localStorage.setItem("tovu.admin.dashboard.recent-activity.open", "1");
    fetchMock.mockImplementation(routeFetch(successRoutes()));
    render(<Dashboard />);
    expect(screen.getByRole("button", { name: "Recently updated" })).toHaveAttribute("aria-expanded", "true");
  });
});

it("names an untitled activity row Untitled rather than leaving the link empty", async () => {
  fetchMock.mockImplementation(routeFetch({
    ...successRoutes(),
    "/posts": () => Promise.resolve(jsonResponse({
      posts: [{ post: { id: "post-x", slug: "post-x", kind: "post", title: "", status: "draft", updatedAt: "2026-08-01T09:00:00.000Z" } }],
    })),
  }));
  const { container } = render(<Dashboard />);
  await waitFor(() => expect(activityTitles(container)).toContain("Untitled"));
});

it("Publish All opens the App-level publish request with no pre-set criteria", async () => {
  fetchMock.mockImplementation(routeFetch(successRoutes()));
  render(<Dashboard />);
  await screen.findByText("editorial");
  const open = renderHook(() => usePublishRequest());
  expect(open.result.current).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Publish All" }));
  expect(open.result.current).toMatchObject({ criteria: {} });
  act(() => closePublishRequest());
  expect(open.result.current).toBeNull();
});

it("shows the empty activity state when there are no posts or pages yet", async () => {
  fetchMock.mockImplementation(routeFetch({
    ...successRoutes(),
    "/posts": () => Promise.resolve(jsonResponse({ posts: [] })),
    "/pages": () => Promise.resolve(jsonResponse({ posts: [] })),
  }));
  render(<Dashboard />);
  expect(await screen.findByText("Nothing published or drafted yet.")).toBeInTheDocument();
});
