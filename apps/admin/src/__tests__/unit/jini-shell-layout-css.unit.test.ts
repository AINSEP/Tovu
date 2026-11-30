import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "postcss";
import { expect, it } from "vitest";
import { effectiveDeclarationsFor } from "./css-declarations.test-helper";

const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

it("keeps Jini's native drawer backdrop a full-screen neutral scrim, including on hover", () => {
  const backdrop = effectiveDeclarationsFor(css, ".jini-admin-sidebar-backdrop");
  expect(backdrop).toContain("position: fixed;");
  expect(backdrop).toContain("inset: 0;");
  expect(backdrop).toContain("background: var(--jini-overlay-bg-navigation);");
  expect(backdrop).toContain("border: 0;");
  expect(backdrop).toContain("border-radius: 0;");
  expect(backdrop).toContain("padding: 0;");
  expect(effectiveDeclarationsFor(css, ".jini-admin-sidebar-backdrop:hover")).toContain("opacity: 1;");
});

it("shows Jini's topbar only in the existing mobile drawer breakpoint", () => {
  const base = parse(css).nodes.filter((node) => node.type === "rule").map((node) => node.toString()).join("\n");
  expect(effectiveDeclarationsFor(base, ".jini-admin-topbar")).toContain("display: none;");
  const mobile: string[] = [];
  parse(css).walkAtRules("media", (rule) => { if (rule.params === "(max-width: 900px)") mobile.push(rule.toString()); });
  expect(effectiveDeclarationsFor(mobile.join("\n"), ".jini-admin-topbar")).toContain("display: flex;");
  expect(effectiveDeclarationsFor(css, ".jini-admin-topbar-toggle")).toContain("background: transparent;");
});
