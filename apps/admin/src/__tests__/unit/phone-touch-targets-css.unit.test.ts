import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "postcss";
import { describe, expect, it } from "vitest";

/**
 * @file Regression (90f04f64a): the phone floor gave buttons a 40px `min-height` at a higher
 * specificity than Media's 44px action buttons, so it pulled them down to 40 on phones; modal
 * dialogs render in <body>, outside `.jini-admin-content`, and got no floor at all (35-37px). jsdom has
 * no layout, so this pins the rule text; the 44px result was measured in Chrome at 375px.
 */

const stylesCss = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
const SCOPE = ":is(.jini-admin-content, .jini-dialog, .confirm-dialog, .login-screen)";

/** Declarations of `selector` inside `@media (max-width: 640px)`, last one winning. */
function phoneDeclarations(selector: string): Record<string, string> {
  const declarations: Record<string, string> = {};
  parse(stylesCss).walkRules((rule) => {
    const parent = rule.parent;
    if (parent?.type !== "atrule" || (parent as unknown as { params: string }).params !== "(max-width: 640px)") return;
    if (!rule.selectors.includes(selector)) return;
    rule.walkDecls((decl) => { declarations[decl.prop] = decl.value; });
  });
  return declarations;
}

describe("phone touch targets are 44px", () => {
  it("floors every button-like control in the page body and in dialogs at 44px tall", () => {
    const selector = `${SCOPE} :is(button, select, summary, [role="button"], a.btn-primary, a.btn-secondary, a.btn-ghost):not([role="switch"])`;
    expect(phoneDeclarations(selector)).toEqual({ "min-height": "44px" });
  });

  it("floors buttons at 44px wide", () => {
    expect(phoneDeclarations(`${SCOPE} :is(button, [role="button"]):not([role="switch"])`)).toEqual({ "min-width": "44px" });
  });

  it("gives text fields the same 44px floor so a field and its button stay one height", () => {
    const selector = `${SCOPE} input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"], [type="hidden"])`;
    expect(phoneDeclarations(selector)).toEqual({ "min-height": "44px" });
  });

  // Regression: the ring was `inset: -10px -4px`, which from the 36x20 / 34x20 padding boxes left
  // both switches 40px tall (measured 38x22 visible track at 375px on Add-ons). The AI Assistant
  // visitor switch (also a 36x20 padding box) had no ring at all until it joined the same list.
  // Grid rows split the screen's height, so the sign-in card and the password recovery card sat a
  // third of a screen apart (seen at 390px, 2026-11-05).
  it("keeps the sign-in cards together in the middle of the screen", () => {
    let rule = "";
    // The moved Login markup renders `jini-login-screen` (w3-users-sec); read the rule that styles it.
    parse(stylesCss).walkRules((found) => { if (found.selectors.includes(".jini-login-screen")) rule = found.toString(); });
    expect(rule).toContain("align-content: center");
    // Centred at a fixed height, a taller open recovery card would be cut off above the screen.
    expect(rule).toContain("min-height: 100vh");
  });

  // Before the topbar move, the earlier layout had a separate phone offset:
  // The pair rests beside the assistant button, centred on it. The desktop offset assumes 32px
  // buttons, so at the phone's 44px they sat 6px high (measured at 390px, 2026-11-05).
  it("keeps each scroll jump button at 44px in the topbar", () => {
    const sharedPath = fileURLToPath(import.meta.resolve("@jini-ai/ui/styles/admin.css"));
    const shared = parse(readFileSync(sharedPath, "utf8"));
    const dimensions: Record<string, string> = {};
    // The shared widget owns its touch target; the host changes only its placement.
    shared.walkAtRules("media", (media) => {
      if (media.params !== "(max-width: 640px)") return;
      media.walkRules(".jini-scroll-jump__btn", (rule) => {
        rule.walkDecls((decl) => { dimensions[decl.prop] = decl.value; });
      });
    });
    expect(dimensions).toMatchObject({ width: "44px", height: "44px" });
  });

  it("rings the pill switches with an invisible hit area at least 44px each way", () => {
    const ring = phoneDeclarations(':is(.jini-agent-plugin-switch, .theme-explore-switch, .assistant-toggle--switch input[role="switch"])::before');
    expect(ring).toEqual({ content: '""', position: "absolute", inset: "-12px -5px" });
    const [block, inline] = ring.inset!.split(" ").map((value) => -Number.parseFloat(value));
    // Smallest padding box the ring wraps: the theme-explore switch's 34x20.
    expect(20 + 2 * block!).toBeGreaterThanOrEqual(44);
    expect(34 + 2 * inline!).toBeGreaterThanOrEqual(44);
  });
});
