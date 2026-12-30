import { ADMIN_PANELS } from "../../panels";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { buildAdminFieldIndex, renderAdminFieldIndex } from "../../../../../development/scripts/lib/admin-field-index";
import { buildAdminAgentPages, listAdminAgentScreens, type AdminAgentScreen } from "../agent-pages";

const ADMIN_AGENT_PAGE_PATHS: Readonly<Record<string, string>> = Object.fromEntries(listAdminAgentScreens().map(screen => [screen.id, screen.path]));

/**
 * @file Drift guard for `apps/website/src/features/site-inspection/admin-screens.generated.ts`, the
 * server-side copy of this app's agent-navigable screen list that `site_describe_capabilities`
 * reports.
 *
 * The server cannot import `panels.tsx` (a browser bundle of React render thunks), so that file is
 * generated from {@link listAdminAgentScreens} and checked in. The second test below FAILS the moment
 * the two disagree — a panel added, removed, renamed or relabelled, or a per-route agent page id
 * changed — so the copy can never go stale silently.
 *
 * After an intentional panel change, regenerate from `apps/admin`:
 *   UPDATE_ADMIN_SCREENS_MANIFEST=1 npx vitest run src/lib/__tests__/admin-screens-manifest.unit.test.ts
 *
 * No CI job runs this file while ci.yml is disabled. It runs as the root `npm run
 * check:admin-screens-drift` script, which `development/scripts/ci-local.sh` includes as a gate.
 */

const MANIFEST_PATH = path.resolve(__dirname, "../../../../website/src/features/site-inspection/admin-screens.generated.ts");

/** Renders the generated server-side module. Only this test writes it. */
function renderAdminScreensManifest(screens: readonly AdminAgentScreen[]): string {
  const rows = screens
    .map((screen) => `  ${JSON.stringify(screen)},`)
    .join("\n");
  return `/**
 * @file GENERATED — do not edit by hand. The admin app's agent-navigable screens (id, sidebar label,
 * route path relative to \`/admin\`), exactly as \`apps/admin/src/lib/agent-pages.ts\`'s
 * \`listAdminAgentScreens()\` derives them from \`panels.tsx\`'s \`ADMIN_PANELS\`.
 *
 * Checked in because the server cannot import that browser bundle. Guarded by
 * \`apps/admin/src/lib/__tests__/admin-screens-manifest.unit.test.ts\`, which fails when this list and
 * \`ADMIN_PANELS\` disagree. Regenerate from \`apps/admin\`:
 *   UPDATE_ADMIN_SCREENS_MANIFEST=1 npx vitest run src/lib/__tests__/admin-screens-manifest.unit.test.ts
 */

import type { AgentNavigationScreen } from "@jini-ai/core/contracts/site/agentic";

export const ADMIN_SCREENS: readonly AgentNavigationScreen[] = [
${rows}
];
`;
}

describe("listAdminAgentScreens", () => {
  it("is ADMIN_AGENT_PAGE_PATHS in order, each with the label buildAdminAgentPages shows for it", () => {
    const screens = listAdminAgentScreens();
    const pages = buildAdminAgentPages();

    expect(screens.map((screen) => screen.id)).toEqual(Object.keys(ADMIN_AGENT_PAGE_PATHS));
    for (const screen of screens) {
      expect(screen.path).toBe(ADMIN_AGENT_PAGE_PATHS[screen.id]);
      expect(screen.label).toBe(pages[screen.id]?.label);
    }
  });
});

describe("admin-screens.generated.ts (the server-side copy)", () => {
  it("matches listAdminAgentScreens() exactly", async () => {
    const expected = listAdminAgentScreens();
    if (process.env.UPDATE_ADMIN_SCREENS_MANIFEST === "1") {
      expect(process.env.CI, "UPDATE_ADMIN_SCREENS_MANIFEST=1 is forbidden in CI; check drift without rewriting the manifest").toBeFalsy();
      writeFileSync(MANIFEST_PATH, renderAdminScreensManifest(expected));
    }

    // Imported through a computed path, not a literal specifier: Vite resolves a literal at
    // transform time, which would fail the whole file before the regenerate branch above could
    // create a missing manifest.
    const { ADMIN_SCREENS } = (await import(/* @vite-ignore */ MANIFEST_PATH)) as {
      ADMIN_SCREENS: readonly AdminAgentScreen[];
    };

    expect(
      ADMIN_SCREENS,
      "apps/website's admin-screens.generated.ts has drifted from ADMIN_PANELS — if the panel change was intentional, regenerate it: cd apps/admin && UPDATE_ADMIN_SCREENS_MANIFEST=1 npx vitest run src/lib/__tests__/admin-screens-manifest.unit.test.ts",
    ).toEqual(expected);
    // Values alone miss hand edits that type-strip at runtime (a duplicated `import type` broke tsc
    // on main 2026-11-01 while this guard stayed green), so the checked-in text must be the render.
    expect(readFileSync(MANIFEST_PATH, "utf8"), "admin-screens.generated.ts was edited by hand — regenerate it (see above)").toBe(renderAdminScreensManifest(expected));
  });
});


it("every admin panel has a one-line plain-language description, including opted-out panels", () => {
  for (const panel of ADMIN_PANELS) {
    expect(panel.description?.trim(), `${panel.id} needs a what-you-do-here description`).toBeTruthy();
    expect(panel.description).not.toMatch(/[\r\n]/);
  }
  for (const screen of listAdminAgentScreens()) {
    expect(screen.description).toBeTruthy();
    expect(screen.routeTemplates).toContain(screen.path.split("?")[0]);
  }
});

// Assistant screen search reads only the label and description, so a tab is findable only if named.
it("the Integrations screen's description names its tabs", () => {
  const providers = listAdminAgentScreens().find((screen) => screen.id === "providers");
  for (const tab of ["External MCP", "Always allow", "MCP Server", "Webhooks"]) {
    expect(providers?.description).toContain(tab);
  }
});


it("the field index covers the panels and every published field declaration", () => {
  const repoDir = path.resolve(__dirname, "../../../../..");
  const index = path.resolve(repoDir, "apps/website/src/features/site-inspection/admin-screen-fields.generated.ts");
  const expected = renderAdminFieldIndex({ repoDir, screens: listAdminAgentScreens() });
  expect(readFileSync(index, "utf8"),
    "Admin field placements drifted. Run node --import tsx development/scripts/generate-admin-field-index.ts after refreshing the panel manifest.",
  ).toEqual(expected);
});

it("field coverage includes quoted handle options and literal JSX expressions", () => {
  const repoDir = mkdtempSync(path.join(tmpdir(), "admin-field-index-test-"));
  try {
    const admin = path.join(repoDir, "apps/admin");
    const fields = path.join(admin, "src/features/settings");
    mkdirSync(path.join(admin, "node_modules/@jini-ai"), { recursive: true });
    mkdirSync(fields, { recursive: true });
    writeFileSync(path.join(fields, "AdminAppearance.tsx"), [
      'agentHandle({ handle: "show-date" }, { "role": "field", label: "Date display" });',
      '<input data-agent-element={"show-time"} data-agent-role={"field"} aria-label="Time display" />;',
    ].join("\n"));
    const index = buildAdminFieldIndex({ repoDir, screens: listAdminAgentScreens() });
    const appearance = index.find(({ screenId, path: destination }) => screenId === "admin-ui" && destination.endsWith("?tab=appearance"));
    expect(appearance?.fields).toEqual([
      { handle: "show-date", label: "Date display" },
      { handle: "show-time", label: "Time display" },
    ]);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});
