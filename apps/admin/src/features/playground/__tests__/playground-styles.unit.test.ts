import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

const css = readFileSync(join(process.cwd(), "src/styles/playground.css"), "utf8");

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

/** The DOM `RoutedA2uiSurfaceCard` portals onto the canvas. */
function drawSurface(): void {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  document.body.innerHTML = `
    <div class="playground-drawn-surface">
      <div class="a2ui-column"><div class="a2ui-row">
        <div class="a2ui-card">Posts</div><div class="a2ui-card">Pages</div>
      </div></div>
    </div>`;
}

/** Every value the stylesheet declares for `property` on the first element matching `selector`.
 *  jsdom does not compute `gap` or `var()` shorthands, so this reads the matching rules instead. */
function declared(selector: string, property: string): string[] {
  const element = document.querySelector(selector)!;
  return Array.from(document.styleSheets[0]!.cssRules)
    .filter((rule): rule is CSSStyleRule => "selectorText" in rule)
    .filter((rule) => element.matches(rule.selectorText))
    .map((rule) => rule.style.getPropertyValue(property))
    .filter(Boolean);
}

it("frames each drawn surface and keeps room above it for the dismiss button", () => {
  drawSurface();
  expect(declared(".playground-drawn-surface", "border")).toEqual(["1px solid var(--border)"]);
  expect(declared(".playground-drawn-surface", "padding")).toEqual(["44px var(--space-4) var(--space-4)"]);
});

it("spaces, wraps and frames the cards a reply draws side by side", () => {
  drawSurface();
  expect(declared(".a2ui-row", "gap")).toEqual(["var(--space-3)"]);
  expect(declared(".a2ui-row", "flex-wrap")).toEqual(["wrap"]);
  expect(declared(".a2ui-card", "border")).toEqual(["1px solid var(--border)"]);
});
