import { fireEvent, render, screen, within } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Themes } from "../Themes";
import type { ThemesController } from "../hooks/use-themes.hooks";
import { NO_THEME_ID, type PresentationSettings } from "@/features/themes/api/themes-api.types";

/**
 * These tests drive the Themes screen through `useThemesHook` and never meant to touch the network, so
 * the live "Held back on import" hook (which would fetch and add its own status/alert regions) is
 * swapped for its "section unavailable" state. Its own behaviour is covered in `held-back-themes.unit.test.tsx`.
 */
vi.mock("../hooks/use-held-back-themes.hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hooks/use-held-back-themes.hooks")>()),
  useWiredHeldBackThemes: () => ({
    status: "hidden", listFailure: null, themes: [], chosenThemeHeldBack: null, rows: {}, restoredNotice: null,
    dialog: { open: false, title: "", body: "", confirmLabel: "", onConfirm: () => {}, onCancel: () => {} },
    retry: async () => {}, check: async () => {}, requestRestore: async () => {}, dismissRestoredNotice: () => {},
  }),
}));


/**
 * @file `Themes` (Themes screen) — driven through the `useThemesHook` dependency-injection
 * seam. `features/themes` was 3.6% covered with no dedicated test file before this pass.
 */

const SETTINGS: PresentationSettings = {
  workspaceId: "w1",
  activeThemeId: "signal",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

function baseController(overrides: Partial<ThemesController> = {}): ThemesController {
  return {
    settings: SETTINGS,
    themes: ["tovu-official", "column", "signal"],
    error: null,
    busyTheme: null,
    activate: vi.fn(async () => {}),
    // Identity `t` — matches what this screen got from a real, unmocked `useAdminLocale()` call
    // before this hook's own i18n pass (defaults to "en", and THEMES_DICT has no "en" entries, so
    // every lookup already fell through to `?? key`), so every existing literal-English-string
    // assertion below stays valid unchanged.
    t: (key: string) => key,
    ...overrides,
  };
}

afterEach(() => {
  // A tab click now drives real `history.replaceState` via `lib/router`'s `navigate()` (ADR-063) —
  // reset between tests so one test's tab click can't leak a `?tab=` into the next, same
  // convention `Deployment.unit.test.tsx`'s own afterEach documents for the identical reason.
  window.history.replaceState(null, "", "/");
});

describe("loading and error states", () => {
  it("shows a loading placeholder before settings have loaded", () => {
    render(<Themes useThemesHook={() => baseController({ settings: null, themes: [] })} />);
    expect(screen.getByText("Loading themes…")).toBeInTheDocument();
  });

  it("shows the error message instead of the grid when the initial load failed (no settings yet)", () => {
    render(
      <Themes
        useThemesHook={() => baseController({ settings: null, themes: [], error: "failed to load themes" })}
      />,
    );
    expect(screen.getByText("failed to load themes")).toBeInTheDocument();
    expect(screen.queryByText("Themes")).not.toBeInTheDocument();
  });

  it("shows a non-fatal error banner alongside the grid once settings have already loaded", () => {
    render(<Themes useThemesHook={() => baseController({ error: "failed to switch theme" })} />);
    expect(screen.getByText("failed to switch theme")).toBeInTheDocument();
    expect(screen.getByText("Themes")).toBeInTheDocument();
  });

  it("renders the server's activation refusal with its incident reference, not a bare generic line", () => {
    const error = "This structure copy still needs styling. Ask the assistant to finish its design before activating it. Reference ERR-5B17-2016-A193-F8BC.";
    render(<Themes useThemesHook={() => baseController({ error })} />);
    const banner = screen.getByText(/structure copy still needs styling/);
    expect(banner).toHaveTextContent("ERR-5B17-2016-A193-F8BC");
    expect(banner.closest(".notice")).toHaveClass("error");
  });
});

describe("stranded active theme", () => {
  it("shows no warning when the active theme is present in the discovered set (the normal case)", () => {
    render(<Themes useThemesHook={() => baseController()} />);
    expect(screen.queryByText(/no longer available/i)).not.toBeInTheDocument();
  });

  it("warns, naming the missing theme id, when settings.activeThemeId resolves to nothing the server discovered", () => {
    render(
      <Themes
        useThemesHook={() =>
          baseController({
            settings: { ...SETTINGS, activeThemeId: "deleted-theme" },
            themes: ["tovu-official", "column", "signal"], // "deleted-theme" is absent
          })
        }
      />,
    );
    const warning = screen.getByText(/no longer available/i);
    expect(warning).toHaveTextContent("deleted-theme");
    expect(warning.closest(".notice")).toHaveClass("warning");
    expect(warning.closest(".notice")).not.toHaveClass("error");
    // Honest, not alarmist — see rules.ts's isStrandedActiveTheme doc for why this is a real
    // (site-down) consequence that must still not be worded as data loss.
    expect(warning).toHaveTextContent(/no content was lost/i);
  });

  it("still renders every theme card and grid controls normally alongside the warning", () => {
    render(
      <Themes
        useThemesHook={() =>
          baseController({ settings: { ...SETTINGS, activeThemeId: "deleted-theme" } })
        }
      />,
    );
    expect(screen.getByText(/no longer available/i)).toBeInTheDocument();
    expect(screen.getByText("tovu-official")).toBeInTheDocument();
    expect(screen.getByText("column")).toBeInTheDocument();
    expect(screen.getByText("signal")).toBeInTheDocument();
    // None of the cards claim to be Active — the whole point is that nothing legitimately can.
    for (const toggle of screen.getAllByRole("switch")) expect(toggle).not.toBeChecked();
  });
});

describe("theme grid", () => {
  it("shows the template compatibility warning next to the theme controls", () => {
    render(<Themes useThemesHook={() => baseController()} />);
    expect(screen.getByText("Switching themes can change how posts and pages look if the new theme lacks their templates.")).toBeVisible();
  });


  it("titles each card with the theme's display name as authored, falling back to the id", () => {
    render(<Themes useThemesHook={() => baseController({ themeNames: { "tovu-official": "Tovu Theme" } })} />);
    expect(screen.getByRole("heading", { name: "Tovu Theme" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "column" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "tovu-official" })).not.toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Activate Tovu Theme" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Explore Tovu Theme" })).toBeInTheDocument();
  });

  it("names the picker so assistive tech can identify it — regression for a previously nameless <div>", () => {
    render(<Themes useThemesHook={() => baseController()} />);
    expect(screen.getByRole("group", { name: "Themes" })).toBeInTheDocument();
  });

  it("shows the active theme's Activate switch ON, and turning it off is the toolbar's turn-the-theme-off (the sentinel)", async () => {
    const user = userEvent.setup();
    const activate = vi.fn(async () => {});
    render(<Themes useThemesHook={() => baseController({ activate })} />);
    const activeCard = screen.getByText("signal").closest(".theme-card") as HTMLElement;
    expect(activeCard).toHaveClass("active");
    const toggle = within(activeCard).getByRole("switch", { name: "Activate signal" });
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAttribute("title", "Turn the theme off");
    await user.click(toggle);
    expect(activate).toHaveBeenCalledWith({ themeId: NO_THEME_ID });
  });

  it("gives every inactive theme an OFF Activate switch that calls activate(themeId)", async () => {
    const user = userEvent.setup();
    const activate = vi.fn(async () => {});
    render(<Themes useThemesHook={() => baseController({ activate })} />);

    const columnCard = screen.getByText("column").closest(".theme-card") as HTMLElement;
    const toggle = within(columnCard).getByRole("switch", { name: "Activate column" });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAttribute("title", "Activate");
    await user.click(toggle);
    expect(activate).toHaveBeenCalledWith({ themeId: "column" });
  });

  it("keeps every card where it is after activating, so a double-click cannot hit a second theme", () => {
    const cardOrder = () => [...document.querySelectorAll(".theme-card")].map((card) => within(card as HTMLElement).getByRole("switch").getAttribute("aria-label"));
    const opened = render(<Themes useThemesHook={() => baseController()} />);
    const before = cardOrder();
    expect(before[0]).toBe("Activate signal");
    opened.rerender(<Themes useThemesHook={() => baseController({ settings: { ...SETTINGS, activeThemeId: "tovu-official" } })} />);
    expect(cardOrder()).toEqual(before);
    opened.unmount();
    render(<Themes useThemesHook={() => baseController({ settings: { ...SETTINGS, activeThemeId: "tovu-official" } })} />);
    expect(cardOrder()[0]).toBe("Activate tovu-official");
  });

  it("activates once on a double-click, even if the grid moves between the two clicks", async () => {
    const user = userEvent.setup();
    const activate = vi.fn().mockResolvedValue(undefined);
    render(<Themes useThemesHook={() => baseController({ activate })} />);
    await user.dblClick(screen.getByRole("switch", { name: "Activate column" }));
    expect(activate.mock.calls).toEqual([[{ themeId: "column" }]]);
  });

  it("stays on the tab it opened on when the theme is turned off, so other cards do not appear under the pointer", () => {
    const themeTiers = { signal: "static" } as const;
    const opened = render(<Themes useThemesHook={() => baseController({ themeTiers })} />);
    opened.rerender(<Themes useThemesHook={() => baseController({ themeTiers, settings: { ...SETTINGS, activeThemeId: NO_THEME_ID } })} />);
    expect(screen.getByRole("tab", { name: /^Static/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("signal")).toBeInTheDocument();
  });

  it("disables every Activate switch while any one theme is busy, and names Activating… on that one", () => {
    render(<Themes useThemesHook={() => baseController({ busyTheme: "column" })} />);
    const columnSwitch = screen.getByRole("switch", { name: "Activating… column" });
    const officialCard = screen.getByText("tovu-official").closest(".theme-card") as HTMLElement;
    const officialSwitch = within(officialCard).getByRole("switch", { name: "Activate tovu-official" });
    expect(columnSwitch).toBeDisabled();
    expect(columnSwitch).toHaveAttribute("aria-busy", "true");
    expect(officialSwitch).toBeDisabled();
    expect(officialSwitch).not.toBeChecked();
  });

  it("names the active card's switch Turning off… while the theme is being turned off", () => {
    render(<Themes useThemesHook={() => baseController({ busyTheme: NO_THEME_ID })} />);
    const toggle = screen.getByRole("switch", { name: "Turning off… signal" });
    expect(toggle).toBeChecked();
    expect(toggle).toBeDisabled();
  });

  it("gives every Activate/Explore button a page-wide-unique accessible name naming its own theme — a generic browser agent reads the accessibility tree, not this repo's own agentHandle() data-agent-label", () => {
    render(<Themes useThemesHook={() => baseController()} />);
    // Page-wide `screen.getByRole` (no `within()` scoping) — this is exactly what a generic
    // accessibility-tree-driven agent would query, and it fails with an ambiguous-match error if
    // two cards' buttons ever share one accessible name again.
    expect(screen.getByRole("switch", { name: "Activate tovu-official" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Activate column" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Activate signal" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Explore tovu-official" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Explore column" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Explore signal" })).toBeInTheDocument();
  });

  it("renders a card for every theme, using known blurb copy where available and blank otherwise", () => {
    render(<Themes useThemesHook={() => baseController({ themes: ["signal", "some-unknown-theme"] })} />);
    expect(screen.getByText(/bright product-blog/i)).toBeInTheDocument();
    const unknownCard = screen.getByText("some-unknown-theme").closest(".theme-card") as HTMLElement;
    expect(unknownCard.querySelector("p")).toBeEmptyDOMElement();
  });

  it("renders Explore and the ⋮ menu as icon-only buttons (owner 2026-10-08 compass; 2026-10-10 ⋮ replaced Duplicate)", () => {
    render(<Themes useThemesHook={() => baseController({ duplicate: vi.fn(async () => {}) })} />);
    const columnCard = screen.getByText("column").closest(".theme-card") as HTMLElement;
    const explore = within(columnCard).getByRole("button", { name: "Explore column" });
    const menu = within(columnCard).getByRole("button", { name: "More actions for column" });
    expect(explore).toHaveAttribute("title", "Explore");
    for (const control of [explore, menu, within(columnCard).getByRole("switch")]) {
      // No visible label text — the glyph (or the switch knob) is the whole control.
      expect(control.textContent).toBe("");
    }
    expect(explore.querySelector("svg")).not.toBeNull();
    expect(menu.querySelector("svg")).not.toBeNull();
  });
});

describe("View site link", () => {
  it("links out to the public site root", () => {
    render(<Themes useThemesHook={() => baseController()} />);
    const link = screen.getByRole("link", { name: /view site/i });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
    expect(link).toHaveAttribute("href", "/");
    expect(new URL((link as HTMLAnchorElement).href).pathname).toBe("/");
  });

  it("sits in the page header, above one button row of Rescan, Turn the theme off and Publish (owner 2026-10-11)", () => {
    render(<Themes useThemesHook={() => baseController()} />);
    const link = screen.getByRole("link", { name: /view site/i });
    expect(link.closest(".page-header")).not.toBeNull();
    const row = screen.getByRole("button", { name: "Publish themes" }).parentElement;
    expect(row).toHaveClass("page-actions");
    expect(Array.from(row!.children).map((el) => el.textContent)).toEqual([
      "Rescan themes",
      "Turn the theme off",
      "Publish themes",
    ]);
    // Black, white, orange (owner 2026-10-11).
    expect(Array.from(row!.children).map((el) => el.className)).toEqual([
      "btn-explore",
      "btn-secondary",
      "btn-primary",
    ]);
  });
});

describe("Publish section button (plan-publish-sections-2026-09-25.md §2 S3)", () => {
  it("renders the section's own Publish themes button", () => {
    render(<Themes useThemesHook={() => baseController()} />);
    expect(screen.getByRole("button", { name: "Publish themes" })).toBeInTheDocument();
  });
});

describe("tier tabs", () => {
  it("renders exactly four tab-group tabs (not five raw tiers, and no Marketplace tab), each carrying its theme count", () => {
    render(
      <Themes
        useThemesHook={() =>
          baseController({ themeTiers: { "tovu-official": "declarative", column: "static", signal: "static" } })
        }
      />,
    );
    const tabs = screen.getAllByRole("tab");
    // Order is Declarative | Static | Templated | Code, per `THEME_TAB_GROUPS`
    // in rules.ts (commit fd81d10, 2026-08-11 owner feedback: Static reads before Templated
    // since Tovu ships a working static theme today and no templated one yet). Do not
    // "fix" this back to alphabetical/original order — that commit deliberately reordered it.
    // "Soon" is the `TabBarTab.tag` pill between label and count (owner, 2026-10-11) — see the
    // "Soon tags" test below.
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "DeclarativeSoon1",
      "Static2",
      "TemplatedSoon0",
      "CodeSoon0",
    ]);
  });

  it("tags Declarative, Templated and Code with the sidebar's Soon pill but leaves them clickable; Static has no tag (owner 2026-10-11)", async () => {
    const user = userEvent.setup();
    render(<Themes useThemesHook={() => baseController({ themeTiers: { signal: "static" } })} />);
    for (const name of [/^Declarative/, /^Templated/, /^Code/]) {
      const tab = screen.getByRole("tab", { name });
      expect(tab.querySelector(".jini-tab-bar-tag")?.textContent).toBe("Soon");
      expect(tab).not.toBeDisabled();
    }
    expect(screen.getByRole("tab", { name: /^Static/ }).querySelector(".jini-tab-bar-tag")).toBeNull();
    await user.click(screen.getByRole("tab", { name: /^Code/ }));
    expect(window.location.search).toBe("?tab=code");
  });

  it("folds a handlebars-tier theme into the same Templated tab a templated-tier theme uses — owner feedback: 5 raw tiers, 4 conceptual tabs", () => {
    render(
      <Themes
        useThemesHook={() => baseController({ themeTiers: { "tovu-official": "handlebars" } })}
      />,
    );
    // Jini ui 0.7.48 gives a tagged tab a spaced accessible name ("label tag count"); its text content stays "TemplatedSoon1".
    expect(screen.getByRole("tab", { name: "Templated Soon 1" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /^Handlebars/ })).not.toBeInTheDocument();
  });

  it("opens on the tab matching the active theme's tier, not always the first tier", () => {
    // SETTINGS.activeThemeId is "signal" — putting it in the static tier should open Static, not
    // Declarative (the first tier in tab order).
    render(
      <Themes
        useThemesHook={() => baseController({ themeTiers: { signal: "static" } })}
      />,
    );
    expect(screen.getByRole("tab", { name: /^Static/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("signal")).toBeInTheDocument();
    expect(screen.queryByText("column")).not.toBeInTheDocument();
  });

  // ADR-063: a tab click now drives real `navigate()` (`?tab=`), not local state, so a standalone
  // render can't watch its OWN click switch the visible cards anymore — same split
  // `Deployment.unit.test.tsx`'s "?tab= deep linking" describe block uses: one test proves the URL
  // write, a separate one (below, via the `tabId` prop) proves what a given tab shows.
  it("clicking a tab navigates to ?tab=<id>, replacing history rather than pushing", async () => {
    const user = userEvent.setup();
    render(
      <Themes
        useThemesHook={() => baseController({ themeTiers: { column: "static" } })}
      />,
    );
    const historyLength = window.history.length;
    await user.click(screen.getByRole("tab", { name: /^Static/ }));
    expect(window.location.search).toBe("?tab=static");
    expect(window.history.length).toBe(historyLength);
  });

  it("opens directly on the tab named by the tabId prop, showing that tier's cards", () => {
    render(
      <Themes
        tabId="static"
        useThemesHook={() => baseController({ themeTiers: { column: "static" } })}
      />,
    );
    expect(screen.getByRole("tab", { name: /^Static/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("column")).toBeInTheDocument();
    expect(screen.queryByText("signal")).not.toBeInTheDocument();
  });

  it("falls back to the active theme's own tab group for an unrecognized tabId, instead of a blank grid", () => {
    render(
      <Themes
        tabId="not-a-real-tab"
        useThemesHook={() => baseController({ themeTiers: { signal: "static" } })}
      />,
    );
    expect(screen.getByRole("tab", { name: /^Static/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("signal")).toBeInTheDocument();
  });

  // The theme Marketplace tab was deleted 2026-10-04 with the dead marketplace it listed; an old
  // `?tab=marketplace` deep link must land on the themes grid, not an empty screen.
  it("treats a stale ?tab=marketplace link like any unrecognized tab: the active theme's own tab group", () => {
    render(
      <Themes
        tabId="marketplace"
        useThemesHook={() => baseController({ themeTiers: { signal: "static" } })}
      />,
    );
    expect(screen.getByRole("tab", { name: /^Static/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("signal")).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /^Marketplace/ })).not.toBeInTheDocument();
  });

  it("shows a sensible empty state, not an error, for a tier with zero themes", () => {
    render(<Themes tabId="code" useThemesHook={() => baseController()} />);
    expect(screen.getByText("No themes in this tier yet.")).toBeInTheDocument();
    expect(screen.queryByText("failed")).not.toBeInTheDocument();
  });
});

describe("theme card preview", () => {
  it("tries the compressed JPEG first", () => {
    render(<Themes useThemesHook={() => baseController()} />);
    const img = screen.getByText("signal").closest(".theme-card")!.querySelector("img") as HTMLImageElement;
    expect(img).toHaveAttribute("src", "/theme-assets/signal/screenshots/index.jpg");
  });

  it("falls back to the PNG when the JPEG 404s (theme not yet converted), staying an image not a placeholder", () => {
    render(<Themes useThemesHook={() => baseController()} />);
    const card = screen.getByText("signal").closest(".theme-card") as HTMLElement;
    fireEvent.error(card.querySelector("img") as HTMLImageElement);
    const img = card.querySelector("img") as HTMLImageElement;
    expect(img).toBeInTheDocument();
    expect(img).toHaveAttribute("src", "/theme-assets/signal/screenshots/index.png");
    expect(card.querySelector(".theme-card-preview-placeholder")).not.toBeInTheDocument();
  });

  it("falls back to the placeholder only once both the JPEG and the PNG have failed", () => {
    render(<Themes useThemesHook={() => baseController()} />);
    const card = screen.getByText("signal").closest(".theme-card") as HTMLElement;
    fireEvent.error(card.querySelector("img") as HTMLImageElement); // jpg -> png
    fireEvent.error(card.querySelector("img") as HTMLImageElement); // png -> failed
    expect(card.querySelector("img")).not.toBeInTheDocument();
    expect(card.querySelector(".theme-card-preview-placeholder")).toBeInTheDocument();
  });

  it("opens the ImagePreviewModal at the same image when the thumbnail is clicked", async () => {
    const user = userEvent.setup();
    render(<Themes useThemesHook={() => baseController()} />);
    // Every visible card renders its own `ImagePreviewModal` instance — scoped to `card`, not
    // `document`, since a bare `document.querySelector` would grab whichever card happens to be
    // first in the grid instead of the one actually clicked.
    const card = screen.getByText("signal").closest(".theme-card") as HTMLElement;
    await user.click(within(card).getByRole("button", { name: "Expand preview for signal" }));
    const dialog = card.querySelector("dialog.jini-image-preview-modal")!;
    expect(dialog.hasAttribute("open")).toBe(true);
    expect(dialog.querySelector("img")).toHaveAttribute("src", "/theme-assets/signal/screenshots/index.jpg");
  });

  it("closes the modal on the close button, dropping the dialog's open attribute", async () => {
    const user = userEvent.setup();
    render(<Themes useThemesHook={() => baseController()} />);
    const card = screen.getByText("signal").closest(".theme-card") as HTMLElement;
    await user.click(within(card).getByRole("button", { name: "Expand preview for signal" }));
    await user.click(within(card).getByRole("button", { name: "Close preview" }));
    const dialog = card.querySelector("dialog.jini-image-preview-modal")!;
    expect(dialog.hasAttribute("open")).toBe(false);
  });

  it("gives a failed (placeholder) card no click-to-expand trigger", () => {
    render(<Themes useThemesHook={() => baseController()} />);
    const card = screen.getByText("signal").closest(".theme-card") as HTMLElement;
    fireEvent.error(card.querySelector("img") as HTMLImageElement); // jpg -> png
    fireEvent.error(card.querySelector("img") as HTMLImageElement); // png -> failed
    expect(card.querySelector(".theme-card-preview-trigger")).not.toBeInTheDocument();
  });

  it("translates the expanded preview's close button and alt text through the screen's own t, not raw English", async () => {
    const user = userEvent.setup();
    const t = (key: string) =>
      key === "Close preview" ? "[es] Close preview" : key === "{id} theme preview" ? "[es] {id} vista previa" : key;
    render(<Themes useThemesHook={() => baseController({ t })} />);
    const card = screen.getByText("signal").closest(".theme-card") as HTMLElement;
    await user.click(within(card).getByRole("button", { name: "Expand preview for signal" }));
    const dialog = card.querySelector("dialog.jini-image-preview-modal") as HTMLElement;

    expect(within(dialog).getByRole("button", { name: "[es] Close preview" })).toBeInTheDocument();
    expect(dialog.querySelector("img")).toHaveAttribute("alt", "[es] signal vista previa");
  });
});

describe("rescan toast", () => {
  it("renders nothing when there is no rescan notice (the default)", () => {
    render(<Themes useThemesHook={() => baseController()} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows a status toast for an ordinary (non-duplicate) rescan result", () => {
    render(<Themes useThemesHook={() => baseController({ rescanNotice: "added quartz" })} />);
    const toast = screen.getByRole("status");
    expect(toast).toHaveTextContent("added quartz");
  });

  it("shows an alert-toned alert toast when the rescan reports duplicate theme ids", () => {
    render(
      <Themes
        useThemesHook={() =>
          baseController({
            rescanNotice: "no changes — 1 themes. Duplicate theme ids: basic — only one of each will ever load.",
          })
        }
      />,
    );
    const toast = screen.getByRole("alert");
    expect(toast).toHaveTextContent("Duplicate theme ids");
  });

  it("clicking Rescan calls rescan()", async () => {
    const user = userEvent.setup();
    const rescan = vi.fn(async () => {});
    render(<Themes useThemesHook={() => baseController({ rescan })} />);

    await user.click(screen.getByRole("button", { name: "Rescan themes" }));

    expect(rescan).toHaveBeenCalledTimes(1);
  });

  it("shows Rescanning… and disables the button while a rescan is in flight", () => {
    render(<Themes useThemesHook={() => baseController({ rescanning: true })} />);
    const button = screen.getByRole("button", { name: "Rescanning…" });
    expect(button).toBeDisabled();
  });

  it("disables Rescan when the controller offers no rescan() at all", () => {
    render(<Themes useThemesHook={() => baseController({ rescan: undefined, rescanning: false })} />);
    expect(screen.getByRole("button", { name: "Rescan themes" })).toBeDisabled();
  });

  it("enables Rescan when rescan() exists and nothing is in flight", () => {
    render(<Themes useThemesHook={() => baseController({ rescan: vi.fn(async () => {}), rescanning: false })} />);
    expect(screen.getByRole("button", { name: "Rescan themes" })).toBeEnabled();
  });
});

describe("Explore button", () => {
  it("navigates to the theme's own Explore screen via the SPA router", async () => {
    window.history.replaceState(null, "", "/");
    const user = userEvent.setup();
    render(<Themes useThemesHook={() => baseController()} />);
    const columnCard = screen.getByText("column").closest(".theme-card") as HTMLElement;

    await user.click(within(columnCard).getByRole("button", { name: "Explore column" }));

    expect(window.location.pathname).toBe("/admin/themes/explore");
    expect(window.location.search).toBe("?theme=column");
    window.history.replaceState(null, "", "/");
  });
});

describe("no theme (state 3 — the operator handles styling themselves)", () => {
  const themeOff = (overrides: Partial<ThemesController> = {}) =>
    baseController({ settings: { ...SETTINGS, activeThemeId: NO_THEME_ID }, ...overrides });

  it("offers a control for turning the theme off", () => {
    render(<Themes useThemesHook={() => baseController()} />);
    expect(screen.getByRole("button", { name: /turn the theme off/i })).toBeInTheDocument();
  });

  it("turning the theme off PATCHes the sentinel, not an empty string or a theme id", () => {
    // `""` is the one wrong value that would look right: the server reads it as "no settings row
    // yet" and falls back to the default theme, so the operator would click "no theme" and get a
    // theme. See `active-theme.ts`'s `NO_THEME_ID` doc.
    const activate = vi.fn(async () => {});
    render(<Themes useThemesHook={() => baseController({ activate })} />);

    fireEvent.click(screen.getByRole("button", { name: /turn the theme off/i }));
    expect(activate).toHaveBeenCalledWith({ themeId: NO_THEME_ID });
  });

  it("says so persistently while the theme is off, and does not call it a problem", () => {
    render(<Themes useThemesHook={themeOff} />);
    const banner = screen.getByText(/no theme is active/i);
    expect(banner).toBeInTheDocument();
    // An operator who chose this must not be told their site is broken; `.notice warning` is what
    // the stranded-theme case uses and this one is not that.
    expect(banner.closest(".notice")).not.toHaveClass("warning");
  });

  it("does NOT show the stranded-theme warning — the sentinel is absent from `themes` too", () => {
    render(<Themes useThemesHook={themeOff} />);
    expect(screen.queryByText(/no longer available/i)).not.toBeInTheDocument();
  });

  it("offers a way back: every theme card still shows Activate, and none claims to be Active", () => {
    render(<Themes useThemesHook={themeOff} />);
    expect(screen.getAllByRole("switch", { name: /Activate/i })).toHaveLength(3);
    for (const themeId of ["tovu-official", "column", "signal"]) {
      const card = screen.getByText(themeId).closest(".theme-card") as HTMLElement;
      const toggle = within(card).getByRole("switch", { name: `Activate ${themeId}` });
      expect(toggle).toBeEnabled();
      expect(toggle).not.toBeChecked();
    }
  });

  it("labels the turn-off control 'Turning off…' and disables it while turning the theme off is in flight", () => {
    render(<Themes useThemesHook={() => baseController({ busyTheme: NO_THEME_ID })} />);
    expect(screen.getByRole("button", { name: "Turning off…" })).toBeDisabled();
  });

  it("keeps the turn-off label but disables it while a DIFFERENT theme is activating", () => {
    render(<Themes useThemesHook={() => baseController({ busyTheme: "column" })} />);
    expect(screen.getByRole("button", { name: "Turn the theme off" })).toBeDisabled();
  });

  it("enables the turn-off control when no theme action is in flight", () => {
    render(<Themes useThemesHook={() => baseController({ busyTheme: null })} />);
    expect(screen.getByRole("button", { name: "Turn the theme off" })).toBeEnabled();
  });

  it("hides the turn-off control while the theme is already off, rather than offering a no-op", () => {
    render(<Themes useThemesHook={themeOff} />);
    expect(screen.queryByRole("button", { name: /turn the theme off/i })).not.toBeInTheDocument();
  });

  it("shows no such banner on an ordinary themed site", () => {
    render(<Themes useThemesHook={() => baseController()} />);
    expect(screen.queryByText(/no theme is active/i)).not.toBeInTheDocument();
  });
});
