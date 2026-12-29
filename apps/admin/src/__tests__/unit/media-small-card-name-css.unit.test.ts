import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { effectiveDeclarationsFor } from "./css-declarations.test-helper";

/**
 * @file A Small media card has no room for a middle-cut name. Hiding the tail showed "short.png" as
 * "sh" with nothing to say it was cut, so both halves must run as one line that ends in an ellipsis.
 */
const css = readFileSync(resolve(process.cwd(), "src/styles/media.css"), "utf8");
const name = '.media-grid[data-size="small"] .media-card-title .jini-middle-truncate';

describe("Small media card names", () => {
  it("end in an ellipsis without dropping either half of the name", () => {
    expect(effectiveDeclarationsFor(css, name)).toBe("display: block; overflow: hidden; text-overflow: ellipsis;");
    expect(effectiveDeclarationsFor(css, `${name} > span`)).toBe("display: inline; overflow: visible;");
    expect(css).not.toMatch(/data-size="small"\][^{]*jini-middle-truncate__tail\s*\{[^}]*display:\s*none/);
  });
});
