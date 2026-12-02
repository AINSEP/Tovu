import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const info = readFileSync(new URL("../../../INFO.md", import.meta.url), "utf8");
const checklist = info.split("## Adding a new admin section")[1]!.split("## Hooks")[0]!;

test("the section checklist names the panel declaration and derived sidebar", () => {
  expect(checklist).toContain("src/panels.tsx");
  expect(checklist).toContain("ADMIN_PANELS");
  for (const field of ["id", "routes", "render", "nav"]) expect(checklist).toContain(`\`${field}\``);
  expect(checklist).toContain("buildNav({ panels: ADMIN_PANELS })");
  expect(checklist).not.toContain("SECTIONS");
});

test("the checklist keeps the agent navigation review and describes its current default", () => {
  expect(checklist).toContain("3. **`src/lib/agent-pages.ts`");
  expect(checklist).toContain("defaultReachable: true");
  expect(checklist).toContain("agentReachable: false");
  expect(checklist).toContain("agentPageId");
});
