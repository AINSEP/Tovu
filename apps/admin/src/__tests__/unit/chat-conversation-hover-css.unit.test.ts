import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { effectiveDeclarationsFor } from "./css-declarations.test-helper";

const stylesheet = readFileSync(resolve(process.cwd(), "src/styles/assistant.css"), "utf8");

describe("conversation row hover colours (TB36)", () => {
  it("raises dark rows visibly above the menu using the current theme's colours", () => {
    // The old surface-2 fill is almost the menu's charcoal. Derive the highlight from
    // the actual menu and ink so Glass's elevated panel also gets a distinct hover fill.
    const hover = effectiveDeclarationsFor(stylesheet, ':root[data-theme="dark"] .jini-conv-item:hover');
    expect(hover).toContain("background: color-mix(in oklab, var(--fg) 12%, var(--tovu-admin-elevated-bg));");
  });

  it("keeps the existing light row hover fill", () => {
    expect(effectiveDeclarationsFor(stylesheet, ".jini-conv-item:hover"))
      .toContain("background: var(--surface-2);");
  });

  it("keeps the active row's resting highlight", () => {
    expect(effectiveDeclarationsFor(stylesheet, ".jini-conv-item-active"))
      .toContain("background: var(--accent-soft, var(--surface-2));");
  });
});
