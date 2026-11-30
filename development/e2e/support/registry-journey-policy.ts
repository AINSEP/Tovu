/** T34's historical registry is narrower than the complete journeys suite. Keep its release
 * journeys explicit so deleting or renaming a registered file cannot silently turn this gate green. */
export interface RegistryStage {
  id: "web" | "pages-pin" | "desktop";
  config: string;
  projects: string[];
  files: string[];
  title?: string;
}

const webFiles = ["smoke", "posts", "pages", "media", "collections", "forms", "widgets-menus",
  "assistant", "plugins", "settings-locale", "themes", "users", "assistant-tool-call",
  "site-import", "release-0113-ui"];
const desktopFiles = ["smoke", "add-site", "site-webview", "global-chat", "site-lifecycle", "settings", "multi-instance"];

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
  if (target === "all") return registryStages;
  if (target === "web") return registryStages.filter(({ id }) => id !== "desktop");
  if (target === "desktop") return registryStages.filter(({ id }) => id === "desktop");
  throw new Error("Registry journeys: Choose all, web or desktop; extra Playwright filters are not accepted.");
}

export function escapeRegistryPattern({ value }: { value: string }, _optional = {}): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
