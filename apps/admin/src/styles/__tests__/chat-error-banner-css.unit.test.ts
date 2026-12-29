import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { effectiveDeclarationsFor } from "../../__tests__/unit/css-declarations.test-helper";

/**
 * @file The chat panel's error banner follows the admin theme. The chat package injects its own
 * `.jini-chat-pane__error` rule (fixed light pink) after the host stylesheets, so the host rule only
 * wins with a more specific selector. jsdom resolves no cascade, so this reads the declared rule.
 */
const assistant = readFileSync(resolve(process.cwd(), "src/styles/assistant.css"), "utf8");

it("colours the error banner from the theme tokens with a selector that beats the package's", () => {
  const banner = effectiveDeclarationsFor(assistant, ".jini-chat-pane .jini-chat-pane__error");
  expect(banner).toMatch(/color: var\(--danger\);/);
  expect(banner).toMatch(/background: var\(--danger-bg\);/);
  expect(banner).toMatch(/border-color: color-mix\(in oklab, var\(--danger\) 35%, transparent\);/);
});
