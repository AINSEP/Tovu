import { readdirSync, readFileSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

// One contact sheet per screen state and scheme: desktop beside phone, so the pictures can be
// reviewed in a fraction of the images.
const root = path.resolve(import.meta.dirname, "../../test-results/ui-pass");
const shots = path.join(root, "shots");
const sheets = path.join(root, "sheets");
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1300, height: 640 } });
const data = (file) => `data:image/jpeg;base64,${readFileSync(file).toString("base64")}`;
for (const screen of readdirSync(shots).filter((n) => statSync(path.join(shots, n)).isDirectory())) {
  const files = readdirSync(path.join(shots, screen)).filter((f) => f.endsWith(".jpg"));
  mkdirSync(path.join(sheets, screen), { recursive: true });
  for (const scheme of ["light", "dark"]) {
    const states = [...new Set(files.filter((f) => f.endsWith(`-${scheme}.jpg`)).map((f) => f.split("__")[0]))];
    for (const state of states) {
      const cell = (width, css) => {
        const file = path.join(shots, screen, `${state}__${width}-${scheme}.jpg`);
        return files.includes(path.basename(file)) ? `<img style="${css};margin-right:12px;outline:1px solid #888;vertical-align:top" src="${data(file)}">` : "";
      };
      await page.setContent(`<body style="margin:6px;background:#f0f;white-space:nowrap">${cell("desktop", "width:1000px")}${cell("phone", "width:270px")}<div style="font:12px sans-serif;background:#fff;display:inline-block;position:fixed;left:0;bottom:0">${screen} / ${state} / ${scheme}</div>`);
      const height = await page.evaluate(() => Math.min(1500, Math.max(200, ...[...document.images].map((i) => i.getBoundingClientRect().bottom + 6))));
      await page.setViewportSize({ width: 1300, height: Math.ceil(height) });
      await page.screenshot({ path: path.join(sheets, screen, `${state}-${scheme}.jpg`), type: "jpeg", quality: 70 });
    }
  }
}
await browser.close();
