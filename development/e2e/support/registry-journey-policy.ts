/** T34's historical registry is narrower than the complete journeys suite. Keep its release
 * journeys explicit so deleting or renaming a registered file cannot silently turn this gate green. */
export interface RegistryStage {
  id: "web" | "pages-pin" | "desktop" | "packaged-desktop";
  config: string;
  projects: string[];
  files: string[];
  title?: string;
  allowedSkips?: Array<{ file: string; title: string; reason: string }>;
}

const webFiles = ["smoke", "posts", "pages", "media", "collections", "forms", "widgets-menus",
  "assistant", "plugins", "settings-locale", "themes", "users", "assistant-tool-call",
  "site-import", "release-0113-ui"];
const desktopFiles = ["smoke", "add-site", "site-webview", "global-chat", "site-lifecycle", "settings", "multi-instance"];

// These two bodies deliberately compare the checkout's section contract, which may differ
// from the downloaded release. Keep exact titles so a new skip cannot inherit this exception.
export const packagedDesktopStage: RegistryStage = {
  id: "packaged-desktop", config: "development/playwright.desktop-journeys.config.ts", projects: ["electron"],
  files: desktopFiles.map((name) => `development/e2e/desktop/${name}.desktop.ts`),
  allowedSkips: [
    { file: "development/e2e/desktop/smoke.desktop.ts",
      title: "launch lands on Websites with every section present and the tracked site's card",
      reason: "Expected sections come from the checkout's contracts/sections.ts, which may differ from the release." },
    { file: "development/e2e/desktop/smoke.desktop.ts",
      title: "clicking every inert section and the Settings gear keeps the Websites screen drawn",
      reason: "Expected inert sections come from the checkout's contracts/sections.ts, which may differ from the release." },
  ],
};

export const registryStages: RegistryStage[] = [
  { id: "web", config: "development/playwright.journeys.config.ts", projects: ["chromium", "chromium-media"],
    files: webFiles.map((name) => `development/e2e/journeys/${name}.journey.ts`) },
  { id: "pages-pin", config: "development/playwright.journeys.config.ts", projects: ["chromium"],
    files: ["development/e2e/journeys/pages.pins.journey.ts"],
    title: "[unrun-edit] HTML written in the editor is saved and rendered in the sandboxed preview" },
  { id: "desktop", config: "development/playwright.desktop-journeys.config.ts", projects: ["electron"],
    files: desktopFiles.map((name) => `development/e2e/desktop/${name}.desktop.ts`) },
];

export function selectRegistryStages({ target }: { target: string }, _optional = {}): RegistryStage[] {
  if (target === "packaged-desktop") return [packagedDesktopStage];
  if (target === "all") return registryStages;
  if (target === "web") return registryStages.filter(({ id }) => id !== "desktop");
  if (target === "desktop") return registryStages.filter(({ id }) => id === "desktop");
  throw new Error("Registry journeys: Choose all, web or desktop (source), or packaged-desktop; extra Playwright filters are not accepted.");
}

export function escapeRegistryPattern({ value }: { value: string }, _optional = {}): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
