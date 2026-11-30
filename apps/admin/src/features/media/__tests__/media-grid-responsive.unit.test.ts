import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("Media grid in a narrow content pane", () => {
  it("keeps the selected card size in every responsive grid rule", () => {
    const css = readFileSync(path.resolve(__dirname, "../../../styles/media.css"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    const gridRules = [...css.matchAll(/\.media-grid\s*\{([^}]*)\}/g)];
    const columns = gridRules.flatMap((rule) =>
      [...rule[1].matchAll(/grid-template-columns\s*:\s*([^;]+);/g)].map((entry) => entry[1]),
    );

    expect(columns.length).toBeGreaterThan(0);
    // A fixed minimum inside a container query silently overrides the Size selector:
    // at 480px, Medium's 187px cards fit twice, but the old 300px override fits once.
    for (const declaration of columns) {
      expect(declaration).toMatch(/minmax\(min\(var\(--media-card-min\),\s*100%\),\s*1fr\)/);
    }
  });
});
