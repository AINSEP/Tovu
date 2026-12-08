import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("./app.css", import.meta.url), "utf8");

test("plain renderer buttons use the light and dark palette without a modifier", () => {
  const button = css.match(/^\.button\s*\{([^}]+)\}/m)?.[1] ?? "";
  assert.match(button, /border:\s*1px solid var\(--border\)/);
  assert.match(button, /background:\s*var\(--surface\)/);
  assert.match(button, /color:\s*var\(--fg\)/);
  const dark = css.match(/^:root\[data-theme='dark'\]\s*\{([^}]+)\}/m)?.[1] ?? "";
  for (const token of ["--border", "--surface", "--fg"]) {
    assert.ok(dark.includes(`${token}:`), `dark mode must override ${token}`);
  }
});
