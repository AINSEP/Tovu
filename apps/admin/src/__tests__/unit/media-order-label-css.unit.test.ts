import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { effectiveDeclarationsFor } from "./css-declarations.test-helper";

/**
 * @file The Media toolbar's "Order by" and "Size" labels are bare `<label>`s from Jini's media screen.
 * Only the selects had a size, so each label rendered at body size, far larger than its own control.
 */
const root = resolve(process.cwd(), "src");
const fontSize = (path: string, selector: string) =>
  effectiveDeclarationsFor(readFileSync(resolve(root, path), "utf8"), selector).match(/(?:^|; )font-size: ([^;]+);/)?.[1];

describe("media toolbar labels", () => {
  it("are the same size as the toolbar's selects", () => {
    const control = fontSize("styles.css", ".toolbar select");

    expect(control).toBe("var(--text-sm)");
    expect(fontSize("styles/media.css", ".media-order-control label")).toBe(control);
  });
});
