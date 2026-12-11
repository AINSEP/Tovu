import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { TOAST_EXIT_MS } from "@jini-ai/ui";
import { parse } from "postcss";
import { describe, expect, it } from "vitest";
import { effectiveDeclarationsFor } from "./css-declarations.test-helper";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const styles = parse(read("src/styles.css"));
const tokens = read("src/styles/kuinetic-tokens.css");
const base = parse(read("src/styles/kuinetic-base.css"));
const motion = base.nodes.filter((node) => node.type === "rule").join("\n");
const stat = ".jini-dashboard-page .jini-dash-stat";
const caret = ".jini-dashboard-page .jini-dash-panel-caret";
const beam = ".theme-card.active::before";

describe("kUInetic admin motion", () => {
  it("imports the scale and base after the themes and before ordinary rules", () => {
    const imports: string[] = [];
    for (const node of styles.nodes) {
      if (node.type === "comment") continue;
      if (node.type !== "atrule" || node.name !== "import") break;
      imports.push(node.params);
    }
    expect(imports.slice(-4)).toEqual([
      "'./admin-themes/classic/admin.css'", "'./admin-themes/glass/admin.css'",
      "'./styles/kuinetic-tokens.css'", "'./styles/kuinetic-base.css'",
    ]);
  });

  it("reads real vendor properties without overriding presets, Jini tokens or theme colours", () => {
    const vendor = read("../../content/themes/__original-themes__/static/tovu-starter/assets/vendor/kuinetic/kuinetic.all.min.js");
    parse(tokens + base.toString()).walkDecls(({ prop, value }) => {
      expect(prop).not.toMatch(/^--(?:kui|jini)-/);
      expect(value).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\(/i);
      for (const [name] of value.matchAll(/--kui-[\w-]+/g)) expect(vendor.includes(name), name).toBe(true);
    });
  });

  it("keeps the toast exit in sync with Jini and the beam bounded when idle", () => {
    const scale = effectiveDeclarationsFor(tokens, ":root");
    expect(scale).toContain("--tovu-kui-duration-fast: 140ms;");
    expect(scale).toContain("--tovu-kui-duration-toggle: 150ms;");
    expect(scale).toContain(`--tovu-kui-toast-exit: ${TOAST_EXIT_MS}ms;`);
    expect(scale).toContain("--tovu-kui-beam-duration: 4.26s;");
    expect(effectiveDeclarationsFor(motion, ".jini-toast")).toContain("jini-toast-in var(--kui-feedback-toast-duration, var(--tovu-kui-duration-fast))");
    expect(effectiveDeclarationsFor(motion, ".jini-toast.leaving")).toContain("jini-toast-out var(--tovu-kui-toast-exit) ease-in forwards");
    expect(effectiveDeclarationsFor(motion, beam)).toContain("var(--kui-beam-border-auto-duration, var(--tovu-kui-beam-duration)) linear 3");
    expect(effectiveDeclarationsFor(motion, ".theme-card.active:hover::before")).toContain("animation-iteration-count: infinite");
  });

  it("targets the lazy dashboard's Jini classes and leaves no later host shorthands to reset motion", () => {
    expect(effectiveDeclarationsFor(motion, stat)).toContain("transition-duration: var(--tovu-kui-duration-fast)");
    expect(effectiveDeclarationsFor(motion, caret)).toContain("transition-duration: var(--kui-icon-toggle-duration, var(--tovu-kui-duration-toggle))");
    styles.walkRules((rule) => {
      if (rule.selectors.some((selector) => [".jini-toast", ".jini-toast.leaving", ".theme-card", beam, stat, caret].includes(selector))) {
        rule.walkDecls(/^(animation|transition)$/, (decl) => { throw decl.error("Keep motion in kuinetic-base.css"); });
      }
    });
  });

  it("disables motion on the actual surfaces for reduced motion and print", () => {
    const policy = base.nodes.find((node) => node.type === "atrule" && node.name === "media"
      && node.params === "(prefers-reduced-motion: reduce), print")?.toString() ?? "";
    for (const selector of [".jini-toast", ".jini-toast.leaving", beam]) {
      expect(effectiveDeclarationsFor(policy, selector)).toContain("animation: none");
    }
    for (const selector of [stat, caret, ".theme-card"]) {
      expect(effectiveDeclarationsFor(policy, selector)).toContain("transition: none");
    }
    expect(effectiveDeclarationsFor(policy, ".theme-card:hover")).toContain("transform: none");
    expect(effectiveDeclarationsFor(policy, beam)).toContain("--border-beam-angle: 45deg");
  });
});
