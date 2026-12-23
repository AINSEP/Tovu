import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { effectiveDeclarationsFor } from "./css-declarations.test-helper";

/**
 * @file A media card's details line ("16:9 · 1.2 MB", upload date) has no tooltip, so anything the
 * line cuts off can never be read from the grid.
 */
const css = readFileSync(resolve(process.cwd(), "src/styles/media.css"), "utf8");

describe("media card details", () => {
  it("wrap instead of being cut off", () => {
    const specs = effectiveDeclarationsFor(css, ".media-card-specs");

    expect(specs).not.toMatch(/text-overflow: ellipsis|white-space: nowrap|overflow: hidden/);
    expect(effectiveDeclarationsFor(css, ".media-card-size")).toMatch(/(?:^|; )flex-wrap: wrap/);
  });
});
