import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const renderer = new URL("../../../apps/desktop/src/renderer/", import.meta.url);
const desktopRequire = createRequire(new URL("../../package.json", renderer));

test("the desktop tab controls follow native overflow when their container resizes", async ({ page }) => {
  const [bundle, css] = await Promise.all([
    build({
      stdin: {
        resolveDir: fileURLToPath(renderer),
        contents: `
          import { createRoot } from "react-dom/client";
          import { TabStrip } from "./app/TabStrip.tsx";

          const projects = Array.from({ length: 6 }, (_, index) => ({
            id: String(index),
            displayName: \`Example website \${index + 1}\`,
            status: "running",
          }));
          const ignore = () => {};
          createRoot(document.getElementById("strip-host")).render(
            <TabStrip projects={projects} activeTab={null} onSelectSitesHome={ignore}
              onSelectTab={ignore} onCloseTab={ignore} />
          );
        `,
        loader: "tsx",
      },
      bundle: true,
      jsx: "automatic",
      // Match the renderer’s single React instance when the shared UI package is linked locally.
      alias: { react: dirname(desktopRequire.resolve("react/package.json")) },
      write: false,
    }),
    readFile(new URL("app.css", renderer), "utf8"),
  ]);

  page.on("pageerror", (error) => { throw error; });
  await page.setViewportSize({ width: 2200, height: 400 });
  await page.setContent('<main id="strip-host" style="width: 2100px"></main>');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });

  const strip = page.getByRole("tablist");
  const left = page.getByRole("button", { name: "Scroll tabs left" });
  const right = page.getByRole("button", { name: "Scroll tabs right" });
  const overflows = () => strip.evaluate((element) => element.scrollWidth > element.clientWidth);
  await expect(strip.getByRole("tab")).toHaveCount(7);
  await expect.poll(overflows).toBe(false);
  await expect(right).toHaveCount(0);

  // Resize the element alone so a window resize listener cannot satisfy this check.
  const host = page.locator("#strip-host");
  await host.evaluate((element) => { element.style.width = "320px"; });
  await expect.poll(overflows).toBe(true);
  await expect(left).toBeDisabled();
  await expect(right).toBeEnabled();

  await right.click();
  await expect(left).toBeEnabled();

  await host.evaluate((element) => { element.style.width = "2100px"; });
  await expect.poll(overflows).toBe(false);
  await expect(left).toHaveCount(0);
  await expect(right).toHaveCount(0);
});
