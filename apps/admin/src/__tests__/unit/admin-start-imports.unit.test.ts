import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * @file These files load before the admin shows its first page, so whatever they import directly is
 * downloaded then too. Screen hooks, the page builder and the screenshot library once were, which added
 * megabytes to every start. They belong in files that load with the screen (or tool) that needs them.
 */
const SRC = path.resolve(import.meta.dirname, "../..");
const START_FILES = ["panels.tsx", "panel-pages.ts", "App.hooks.ts", "integrations/jini-kits.ts", "integrations/html-editor-slot.ts"];
const ON_DEMAND = [
  { what: "the page builder", pattern: /@jini-ai\/canvas\/adapters\/grapesjs|html-editor-engine/ },
  { what: "the screenshot library", pattern: /html2canvas|^\.\/lib\/agent-screenshot$/ },
  { what: "the media screen's wiring", pattern: /media-panel$/ },
];
const SCREEN_HOOKS = /(?:features\/(?:ai-assistant|collections|database|pages|plugins|themes)\/|@jini-ai\/admin\/screens\/(?:collections|plugins)\/).*hooks$/;

/** Every module a file imports or re-exports directly; type-only imports cost nothing at run time. */
function staticImports({ file }: { file: string }): string[] {
  const source = readFileSync(path.join(SRC, file), "utf8");
  return [...source.matchAll(/^(?:import|export)\s+(?!type\b)(?:[^"';]*?\bfrom\s*)?["']([^"']+)["']/gm)].map((match) => match[1]!);
}

describe("files loaded at admin start", () => {
  it.each(START_FILES)("%s imports nothing that belongs to one screen or tool", (file) => {
    const imports = staticImports({ file });
    expect(imports.length).toBeGreaterThan(0);
    for (const { what, pattern } of ON_DEMAND) {
      expect(imports.filter((name) => pattern.test(name)), `${file} loads ${what} at start`).toEqual([]);
    }
  });

  it("panels.tsx leaves each screen's hooks to the file that loads with the screen", () => {
    expect(staticImports({ file: "panels.tsx" }).filter((name) => SCREEN_HOOKS.test(name))).toEqual([]);
  });
});
