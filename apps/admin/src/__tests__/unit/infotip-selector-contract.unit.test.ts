import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "postcss";
import { expect, it } from "vitest";

const src = resolve("src");

it("admin CSS only targets the current Jini InfoTip classes", () => {
  const stale: string[] = [];
  const legacyInfoTip = /\.info-tip(?:-[\w-]+)?(?![\w-])/;
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" }).sort()) {
    if (!file.endsWith(".css")) continue;
    const css = parse(readFileSync(resolve(src, file), "utf8"), { from: file });
    css.walkRules((rule) => {
      if (legacyInfoTip.test(rule.selector)) {
        stale.push(`${file}:${rule.source?.start?.line}: ${rule.selector}`);
      }
    });
  }
  expect(stale, "Use the jini-ui-info-tip classes rendered by Jini").toEqual([]);
});
