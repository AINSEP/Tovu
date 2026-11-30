import { expect, type Browser, type Locator, type Page, type TestInfo } from "@playwright/test";

/** A visible, decodable fixture: signature-only picker fixtures cannot prove image rendering.
 * Canvas keeps the PNG self-contained without adding a binary or an image-library dependency. */
export async function createPreviewImage({ page }: { page: Page },
  { name = "t30-preview-colors.png", reversed = false }: { name?: string; reversed?: boolean } = {},
) {
  const base64 = await page.evaluate((reverse) => {
    const canvas = document.createElement("canvas");
    canvas.width = 960;
    canvas.height = 480;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Attachment preview fixture needs a browser canvas context");
    context.fillStyle = reverse ? "#2854c0" : "#c02828";
    context.fillRect(0, 0, 480, 480);
    context.fillStyle = reverse ? "#c02828" : "#2854c0";
    context.fillRect(480, 0, 480, 480);
    return canvas.toDataURL("image/png").split(",")[1];
  }, reversed);
  return { name, mimeType: "image/png", buffer: Buffer.from(base64, "base64") };
}

/** Visibility alone also passes for an <img> with broken bytes; decode and inspect its pixels. */
export async function expectDecodedPreview({ image }: { image: Locator },
  { reversed = false }: { reversed?: boolean } = {},
): Promise<void> {
  await expect(image).toBeVisible();
  // Gallery navigation changes the label before its object URL finishes decoding. Retry the
  // complete pixel/geometry contract so a stale previous image can never count as the next one.
  await expect(async () => {
    const decoded = await image.evaluate(async (element: HTMLImageElement) => {
      await element.decode();
      const canvas = document.createElement("canvas");
      canvas.width = element.naturalWidth;
      canvas.height = element.naturalHeight;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Attachment preview pixel check needs a browser canvas context");
      context.drawImage(element, 0, 0);
      const bounds = element.getBoundingClientRect();
      return {
        width: element.naturalWidth, height: element.naturalHeight,
        left: Array.from(context.getImageData(240, 240, 1, 1).data),
        right: Array.from(context.getImageData(720, 240, 1, 1).data),
        renderedWidth: bounds.width, renderedHeight: bounds.height,
        insideViewport: bounds.left >= 0 && bounds.top >= 0
          && bounds.right <= window.innerWidth && bounds.bottom <= window.innerHeight,
      };
    });
    expect(decoded.width).toBe(960);
    expect(decoded.height).toBe(480);
    expect(decoded.left).toEqual(reversed ? [40, 84, 192, 255] : [192, 40, 40, 255]);
    expect(decoded.right).toEqual(reversed ? [192, 40, 40, 255] : [40, 84, 192, 255]);
    expect(decoded.renderedWidth).toBeGreaterThan(0);
    expect(decoded.renderedHeight).toBeGreaterThan(0);
    expect(decoded.renderedWidth / decoded.renderedHeight).toBeCloseTo(2, 2);
    expect(decoded.insideViewport, "The decoded image must fit the viewport with the dock open").toBe(true);
  }).toPass({ timeout: 15_000 });
}

/** Attach review evidence without blessing a new baseline or overwriting an approved screenshot. */
export async function attachVisualEvidence(
  { page, browser, testInfo, name }: { page: Page; browser: Browser; testInfo: TestInfo; name: string },
  _optional = {},
): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const environment = await page.evaluate(() => ({
    viewport: { width: innerWidth, height: innerHeight }, deviceScaleFactor: devicePixelRatio,
    locale: navigator.language, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    colorScheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
  }));
  await testInfo.attach(`${name}-environment`, {
    contentType: "application/json",
    body: Buffer.from(JSON.stringify({
      ...environment, browser: browser.version(), node: process.version,
      platform: process.platform, arch: process.arch, project: testInfo.project.name,
      capture: testInfo.config.metadata.visualCapture ?? null,
    }, null, 2)),
  });
  await testInfo.attach(name, {
    contentType: "image/png",
    body: await page.screenshot({ animations: "disabled", caret: "hide", fullPage: false, scale: "css" }),
  });
}
