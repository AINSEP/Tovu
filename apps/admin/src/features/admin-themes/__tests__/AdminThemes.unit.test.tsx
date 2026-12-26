import { render, screen, waitFor } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE, DEFAULT_INTERFACE } from "../../../lib/admin-settings-defaults";
import { type AppearanceConfig, type InterfaceConfig } from "@jini-ai/admin/core/settings-tabs";
import { useAdminThemeDocument, type AdminThemeDocumentEnv, type AdminThemePort } from "../../../admin-themes/use-admin-theme.hooks";
import * as registry from "../../../admin-themes/registry";
import { ADMIN_THEMES, type AdminThemeManifest } from "../../../admin-themes/registry";
import { AdminThemes, AdminThemeSchemeControl, AdminThemeSchemeToggle } from "../AdminThemes";

vi.mock("../../../hooks/use-admin-locale.hooks", () => ({ useAdminLocale: () => "en" }));

/**
 * @file Studio → Admin Themes: one card per registered manifest, a click repaints <html> and saves
 * the choice. The theme cards stay separate from scheme selection. The Appearance and top-bar
 * controls share the same scheme settings port.
 */

function setup({ adminTheme = "classic", theme = "light" as AppearanceConfig["theme"] } = {}) {
  let iface: InterfaceConfig = { ...DEFAULT_INTERFACE, adminTheme };
  let appearance: AppearanceConfig = { ...DEFAULT_APPEARANCE, theme };
  const port: AdminThemePort = {
    loadInterface: () => Promise.resolve(iface),
    loadAppearance: vi.fn(() => Promise.resolve(appearance)),
    saveInterface: vi.fn((next: InterfaceConfig) => { iface = next; return Promise.resolve(["adminTheme"]); }),
    saveAppearance: vi.fn((next: AppearanceConfig) => { appearance = next; return Promise.resolve(["theme"]); }),
  };
  const env: AdminThemeDocumentEnv = { root: document.createElement("html"), storage: { setItem: vi.fn() } };
  render(<AdminThemes port={port} env={env} />);
  return { port, env };
}

describe("AdminThemes", () => {
  it("renders a card per installed theme from its manifest, with the stored one checked", async () => {
    setup({ adminTheme: "default" });
    const cards = await screen.findAllByRole("radio");
    expect(cards.map((card) => card.textContent)).toEqual([expect.stringContaining("Tovu Classic")]);
    expect(cards).toHaveLength(ADMIN_THEMES.length);
    await waitFor(() => expect(screen.getByRole("radio", { name: /Tovu Classic/ })).toHaveAttribute("aria-checked", "true"));
    expect(screen.queryByRole("radio", { name: /Jini Default/ })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Admin Themes" })).toBeInTheDocument();
  });

  it("clicking a card applies the theme to <html> at once and persists it", async () => {
    const { port, env } = setup({ adminTheme: "default" });
    const user = userEvent.setup();
    const card = await screen.findByRole("radio", { name: /Tovu Classic/ });
    await waitFor(() => expect(card).toBeEnabled());
    await user.click(card);
    expect(env.root.getAttribute("data-admin-theme")).toBe("classic");
    expect(port.saveInterface).toHaveBeenCalledWith(DEFAULT_INTERFACE, { ...DEFAULT_INTERFACE, adminTheme: "default" });
    await waitFor(() => expect(card).toHaveAttribute("aria-checked", "true"));
  });

  it.each(["glass", "removed-theme"])("shows Classic active for stored %s without a save or error", async (adminTheme) => {
    const { port } = setup({ adminTheme, theme: "dark" });
    const card = await screen.findByRole("radio", { name: /Tovu Classic/ });
    await waitFor(() => expect(card).toHaveAttribute("aria-checked", "true"));
    expect(screen.getAllByRole("radio")).toHaveLength(1);
    expect(screen.queryByRole("radio", { name: /Glassmorphic/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(port.saveInterface).not.toHaveBeenCalled();
  });

  it("keeps scheme controls off the Theme tab", async () => {
    setup();
    await screen.findByRole("radio", { name: /Tovu Classic/ });
    expect(screen.queryByRole("radiogroup", { name: "Color scheme" })).not.toBeInTheDocument();
    for (const name of ["Light", "Dark", "System"]) {
      expect(screen.queryByRole("radio", { name })).not.toBeInTheDocument();
    }
  });

  it("previews each card from its own manifest swatch", async () => {
    const { container } = render(<AdminThemes port={{
      loadInterface: () => Promise.resolve(DEFAULT_INTERFACE),
      loadAppearance: () => Promise.resolve(DEFAULT_APPEARANCE),
      saveInterface: vi.fn(),
      saveAppearance: vi.fn(),
    }} env={{ root: document.createElement("html") }} />);
    await screen.findAllByRole("radio", { name: /Tovu Classic/ });
    const swatches = [...container.querySelectorAll<HTMLElement>(".admin-theme-swatch")];
    expect(swatches.map((swatch) => swatch.style.getPropertyValue("--swatch-accent"))).toEqual(ADMIN_THEMES.map((theme) => theme.preview.light?.accent));
  });
});

describe("AdminThemes — failed save", () => {
  it("says the theme could not be saved, with the server's reason", async () => {
    const { port } = setup({ adminTheme: "default" });
    vi.mocked(port.saveInterface).mockImplementation(() => Promise.reject(new Error("ledger locked")));
    const user = userEvent.setup();
    const card = await screen.findByRole("radio", { name: /Tovu Classic/ });
    await waitFor(() => expect(card).toBeEnabled());
    await user.click(card);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save the theme: ledger locked");
  });
});

function previewPort(theme: AppearanceConfig["theme"], adminTheme = "classic"): AdminThemePort {
  return {
    loadInterface: () => Promise.resolve({ ...DEFAULT_INTERFACE, adminTheme }),
    loadAppearance: () => Promise.resolve({ ...DEFAULT_APPEARANCE, theme }),
    saveInterface: vi.fn(),
    saveAppearance: vi.fn(),
  };
}

const DARK_SWATCH = { bg: "#000001", surface: "#000002", text: "#000003", accent: "#000004", border: "#000005" };

function manifest(overrides: Partial<AdminThemeManifest>): AdminThemeManifest {
  return { id: "test", name: "Test", schemes: ["light"], stylesheets: { admin: "", chat: "" }, fonts: [], preview: {}, ...overrides };
}

async function swatchOf(container: HTMLElement, name: RegExp) {
  const card = await screen.findByRole("radio", { name });
  await waitFor(() => expect(card).toBeEnabled());
  expect(container.contains(card)).toBe(true);
  return card.querySelector<HTMLElement>(".admin-theme-swatch");
}

describe("AdminThemes — card previews from partial manifests", () => {
  it("draws the theme's first scheme's swatch when the resolved scheme has no preview of its own", async () => {
    const duo = manifest({ id: "duo", name: "Duo", schemes: ["dark", "light"], preview: { dark: DARK_SWATCH } });
    const { container } = render(<AdminThemes port={previewPort("light", "duo")} env={{ root: document.createElement("html") }} themes={[duo]} />);
    const swatch = await swatchOf(container, /Duo/);
    expect(swatch?.dataset.scheme).toBe("light");
    expect(swatch?.style.getPropertyValue("--swatch-accent")).toBe(DARK_SWATCH.accent);
  });

  it("draws no swatch for a theme whose manifest previews no scheme at all", async () => {
    const bare = manifest({ id: "bare", name: "Bare", schemes: [], preview: {} });
    const { container } = render(<AdminThemes port={previewPort("dark", "bare")} env={{ root: document.createElement("html") }} themes={[bare]} />);
    expect(await swatchOf(container, /Bare/)).toBeNull();
  });
});

describe("AdminThemes — previewing the \"system\" scheme", () => {
  const darkQuery = (query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as MediaQueryList;

  it("resolves it against the injected env's media port", async () => {
    const { container } = render(<AdminThemes port={previewPort("system")} env={{ root: document.createElement("html"), matchMedia: darkQuery }} />);
    expect((await swatchOf(container, /Tovu Classic/))?.dataset.scheme).toBe("dark");
  });

  it("resolves it against the browser's matchMedia when no env is injected", async () => {
    const spy = vi.spyOn(window, "matchMedia").mockImplementation(darkQuery);
    try {
      const { container } = render(<AdminThemes port={previewPort("system")} />);
      expect((await swatchOf(container, /Tovu Classic/))?.dataset.scheme).toBe("dark");
    } finally {
      spy.mockRestore();
    }
  });

  it("reads it as light when the browser has no matchMedia at all", async () => {
    const original = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { value: undefined, writable: true, configurable: true });
    try {
      const { container } = render(<AdminThemes port={previewPort("system")} />);
      expect((await swatchOf(container, /Tovu Classic/))?.dataset.scheme).toBe("light");
    } finally {
      Object.defineProperty(window, "matchMedia", { value: original, writable: true, configurable: true });
    }
  });
});

describe("Theme settings feedback", () => {
  it("announces the initial load and offers a retry when the read fails", async () => {
    const port = previewPort("light");
    port.loadAppearance = vi.fn()
      .mockRejectedValueOnce(new Error("settings unavailable"))
      .mockResolvedValue(DEFAULT_APPEARANCE);
    const user = userEvent.setup();

    render(<AdminThemes port={port} env={{ root: document.createElement("html") }} />);

    expect(screen.getByRole("status")).toHaveTextContent("Loading…");
    expect(screen.getByRole("radio")).toBeDisabled();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load theme settings.");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByRole("radio")).toBeEnabled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(port.loadAppearance).toHaveBeenCalledTimes(2);
  });

  it("tabs into the selected scheme and uses arrow keys to focus and select another", async () => {
    const port = previewPort("light");
    vi.mocked(port.saveAppearance).mockResolvedValue([]);
    const user = userEvent.setup();

    render(<AdminThemeSchemeControl port={port} env={{ root: document.createElement("html") }} />);

    const light = screen.getByRole("radio", { name: "Light" });
    await waitFor(() => expect(light).toHaveAttribute("aria-checked", "true"));
    await user.tab();
    expect(light).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    const dark = screen.getByRole("radio", { name: "Dark" });
    expect(dark).toHaveFocus();
    expect(dark).toHaveAttribute("aria-checked", "true");
    expect(light).toHaveAttribute("tabindex", "-1");
    expect(port.saveAppearance).toHaveBeenCalledTimes(1);
  });
});

it("keeps an enabled radio reachable for an unsupported saved scheme", async () => {
  const theme = vi.spyOn(registry, "findAdminTheme").mockReturnValue(manifest({ schemes: ["light"] }));
  try {
    const port = previewPort("dark");
    const user = userEvent.setup();
    render(<AdminThemeSchemeControl port={port} env={{ root: document.createElement("html") }} />);
    const light = screen.getByRole("radio", { name: "Light" });
    await waitFor(() => expect(light).toBeEnabled());
    expect(screen.getByRole("radio", { name: "Dark" })).toBeDisabled();
    await user.tab();
    expect(light).toHaveFocus();
    expect(port.saveAppearance).not.toHaveBeenCalled();
  } finally {
    theme.mockRestore();
  }
});

it("toggles the resolved system scheme and keeps Appearance in sync", async () => {
  let appearance: AppearanceConfig = { ...DEFAULT_APPEARANCE, theme: "system" };
  const port = previewPort("system");
  port.loadAppearance = () => Promise.resolve(appearance);
  port.saveAppearance = vi.fn((next) => { appearance = next; return Promise.resolve(["theme"]); });
  const env = { root: document.createElement("html"), matchMedia: () => ({ matches: true }) };
  function Controls() {
    useAdminThemeDocument({}, { port, env });
    return <><AdminThemeSchemeToggle port={port} env={env} /><AdminThemeSchemeControl port={port} env={env} /></>;
  }
  render(<Controls />);
  const user = userEvent.setup();
  const toggle = screen.getByRole("button", { name: "Dark" });
  await waitFor(() => expect(toggle).toHaveAttribute("aria-pressed", "true"));
  for (const [label, scheme] of [["Light", "light"], ["Dark", "dark"]] as const) {
    await user.click(toggle);
    expect(env.root.getAttribute("data-color-scheme")).toBe(scheme);
    await waitFor(() => expect(screen.getByRole("radio", { name: label })).toHaveAttribute("aria-checked", "true"));
    expect(appearance.theme).toBe(scheme);
  }
});
