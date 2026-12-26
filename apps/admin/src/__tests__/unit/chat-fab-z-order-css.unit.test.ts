import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { parse } from "postcss";
import { describe, expect, it } from "vitest";

/**
 * The chat FAB is the top in-page layer (owner, 2026-10-06: "the chatfab should always have the
 * highest z or else the chat sidebar pane will cover it up"). jsdom computes no stacking, so this
 * pins the stylesheet numbers instead: every `z-index` in the admin's own CSS must sit below the
 * FAB's, unless its selector is listed below as a blocking modal (or a popover a modal opens,
 * which has to clear that modal's backdrop). A new sticky bar, sheet, drawer or popover that goes
 * above the FAB fails here; file it as a modal only if it really blocks the page.
 */
const srcRoot = resolve(process.cwd(), "src");

/** Shell notices whose stylesheets ship in `@jini-ai/admin` but stack inside this admin page
 *  (mounted by `lib/shell-notices-wiring.tsx`); read by package subpath, labelled by that subpath. */
const PACKAGE_CSS = [
  "@jini-ai/admin/shell/components/ServerRestartingBanner/server-restarting-banner.css",
  "@jini-ai/admin/shell/components/AdminFailureNotice/admin-failure-notice.css",
];
const requireFromTest = createRequire(import.meta.url);

/** Selectors allowed above the FAB, each with the reason it may cover it. */
const ABOVE_FAB = new Map<string, string>([
  [".settings-dialog-backdrop", "shared blocking-modal backdrop (confirm dialogs, pickers)"],
  [".jini-settings-dialog-backdrop", "the same blocking-modal backdrop under its package class (one rule with `.settings-dialog-backdrop`)"],
  [".jini-agent-plugin-source-modal", "blocking package-files modal with a backdrop"],
  [".template-source-modal", "blocking template-source modal with a backdrop"],
  [".select-panel.select-panel", "portaled panel opened from WidgetPickerDialog's modal; must clear its backdrop"],
  [".jini-ui-info-tip-bubble", "portaled hint bubble used inside modals; pointer-events: none"],
  [".skip-link", "keyboard-focus skip link, off screen until focused, top-left"],
  [".jini-server-restarting-banner", "server-down status pill, top-centre"],
  [".jini-admin-failure-notice", "floating failure card, top-right; a failure must never be hidden behind the dock or the FAB"],
]);

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : cssFiles(path);
    return entry.name.endsWith(".css") ? [path] : [];
  });
}

interface Layer {
  file: string;
  selector: string;
  value: string;
}

function zIndexLayers(): Layer[] {
  const layers: Layer[] = [];
  const sources = [
    ...cssFiles(srcRoot).map((file) => ({ path: file, label: relative(srcRoot, file) })),
    ...PACKAGE_CSS.map((specifier) => ({ path: requireFromTest.resolve(specifier), label: specifier })),
  ];
  for (const { path, label } of sources) {
    parse(readFileSync(path, "utf8")).walkDecls("z-index", (decl) => {
      const rule = decl.parent;
      if (rule?.type !== "rule") return;
      for (const selector of (rule as unknown as { selectors: string[] }).selectors) {
        layers.push({ file: label, selector, value: decl.value });
      }
    });
  }
  return layers;
}

function fabZIndex(): number {
  const assistant = readFileSync(join(srcRoot, "styles/assistant.css"), "utf8");
  let token: string | undefined;
  parse(assistant).walkDecls("--admin-chat-fab-z", (decl) => {
    token = decl.value;
  });
  return Number(token);
}

describe("chat FAB z-order", () => {
  it("takes its z-index from the --admin-chat-fab-z token", () => {
    const fab = zIndexLayers().filter((layer) => layer.selector === ".chat-fab");
    expect(fab).toEqual([{ file: "styles/assistant.css", selector: ".chat-fab", value: "var(--admin-chat-fab-z)" }]);
    expect(fabZIndex()).toBe(75);
  });

  it("sits above every in-page layer; only blocking modals and their popovers go higher", () => {
    const fab = fabZIndex();
    const above = zIndexLayers()
      .filter((layer) => layer.selector !== ".chat-fab")
      .filter((layer) => {
        const z = Number(layer.value);
        if (!Number.isFinite(z)) throw new Error(`${layer.file} ${layer.selector}: non-numeric z-index "${layer.value}"`);
        return z >= fab;
      })
      .filter((layer) => !ABOVE_FAB.has(layer.selector))
      .map((layer) => `${layer.file} ${layer.selector} z-index: ${layer.value}`);
    expect(above).toEqual([]);
  });

  it("reads the shell notices' layers from their @jini-ai/admin stylesheets, above the FAB", () => {
    const fab = fabZIndex();
    const layers = zIndexLayers();
    for (const selector of [".jini-server-restarting-banner", ".jini-admin-failure-notice"]) {
      const values = layers.filter((layer) => layer.selector === selector).map((layer) => Number(layer.value));
      expect(values.length, selector).toBeGreaterThan(0);
      for (const value of values) expect(value, selector).toBeGreaterThan(fab);
    }
  });

  // Regression (2026-12-22): a FAB dragged left covered a menu item in the open phone drawer.
  it("drops below the phone nav drawer and its backdrop while the drawer is open", () => {
    const layers = zIndexLayers();
    const zOf = (selector: string) => layers.filter((layer) => layer.selector === selector).map((layer) => Number(layer.value));
    const lowered = zOf(".jini-admin-layout:has(.sidebar-backdrop) .chat-fab");
    const drawer = [...zOf(".sidebar-backdrop"), ...zOf(".cms-nav")];
    expect(lowered).toHaveLength(1);
    expect(drawer).toHaveLength(2);
    for (const value of drawer) expect(value).toBeGreaterThan(lowered[0]!);
  });

  it("keeps blocking modals above the FAB", () => {
    const fab = fabZIndex();
    const layers = zIndexLayers();
    for (const selector of [".settings-dialog-backdrop", ".jini-agent-plugin-source-modal", ".template-source-modal"]) {
      const values = layers.filter((layer) => layer.selector === selector).map((layer) => Number(layer.value));
      expect(values.length, selector).toBeGreaterThan(0);
      for (const value of values) expect(value, selector).toBeGreaterThan(fab);
    }
  });

  // Doubled class: `@jini-ai/ui/admin-widgets.css` ships `.select-panel { z-index: 50 }` too, and a
  // single-class host rule loses to it whenever the package's <style> tag lands later.
  it("keeps the select panel above the modal backdrop it opens from, at a specificity the package's 50 cannot beat", () => {
    const layers = zIndexLayers();
    const backdrop = Number(layers.find((layer) => layer.selector === ".settings-dialog-backdrop")?.value);
    expect(layers.filter((layer) => layer.selector === ".select-panel")).toEqual([]);
    const panels = layers.filter((layer) => layer.selector === ".select-panel.select-panel").map((layer) => Number(layer.value));
    expect(panels.length).toBeGreaterThan(0);
    for (const panel of panels) expect(panel).toBeGreaterThan(backdrop);
  });
});
