import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/react";
import { TabBar } from "@jini-ai/ui/tab-strip";
import { describe, expect, it } from "vitest";

/**
 * @file A tab class our stylesheets target must be one Jini still emits. Jini renamed the tab classes
 * and every rule written for the old names stopped applying with no test going red.
 */
const root = resolve(process.cwd(), "src");

/** Every class containing "tab-bar" that any admin stylesheet selects, comments left out. */
function targetedTabClasses(): string[] {
  const sheets = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".css"));
  const css = sheets.map((file) => readFileSync(resolve(root, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""));
  return [...new Set(css.flatMap((sheet) => [...sheet.matchAll(/\.([a-z-]*tab-bar[a-z-]*)/g)].map((match) => match[1]!)))];
}

/** Every class in Jini's `TabBar` with a selected, disabled, counted, tagged, dotted, grouped tab. */
function tabBarClasses(): string[] {
  const view = render(
    <TabBar
      ariaLabel="Sample"
      activeId="selected"
      onChange={() => {}}
      tabs={[
        { id: "selected", label: "Selected", icon: <svg />, count: 2, tag: "Soon", dot: true, dotLabel: "On", group: "Group" },
        { id: "off", label: "Off", disabled: true, count: 0 },
      ]}
    />,
  );
  return [...view.container.querySelectorAll("*")].flatMap((element) => [...element.classList]);
}

/** The Jini media module draws its own strip and exports no page component to render, so its class
 * names are read from the installed file. */
function mediaPageClasses(): string[] {
  const file = resolve(process.cwd(), "node_modules/@jini-ai/admin/dist/media/react/pages/MediaPage.js");
  return [...readFileSync(file, "utf8").matchAll(/className: "([^"]+)"/g)].flatMap((match) => match[1]!.split(" "));
}

describe("admin tab styles", () => {
  it("target only class names that Jini's tab markup carries", () => {
    const targeted = targetedTabClasses();
    const emitted = new Set([...tabBarClasses(), ...mediaPageClasses()]);

    expect(targeted).toEqual(expect.arrayContaining(["jini-ui-tab-bar", "jini-ui-tab-bar-item", "jini-ui-tab-bar-count", "jini-tab-bar-tag"]));
    expect(targeted.filter((name) => !emitted.has(name))).toEqual([]);
  });
});
