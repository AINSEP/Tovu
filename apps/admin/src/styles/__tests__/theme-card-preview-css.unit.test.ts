import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** Theme previews are often full-page captures; a centred crop shows a mid-page band, not the top. */
const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../styles.css"), "utf8");

describe("theme card preview crop", () => {
  it.each([".theme-card-preview img", ".theme-card-preview-trigger img"])("%s shows the top of the screenshot", (selector) => {
    const rule = css.slice(css.indexOf(`\n${selector} {`));
    expect(rule.slice(0, rule.indexOf("}"))).toContain("object-position: top");
  });
});
