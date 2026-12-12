import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { discoverUiControls, scanUiControls, type UiControl } from "../lib/route-tool-control-sources.js";
import { checkStrictParity, type ParityFile } from "../lib/route-tool-parity.js";

const file = "apps/admin/src/Panel.tsx";
const [control] = scanUiControls({ file, source: "<button onClick={save}>Save</button>" });
const id = control!.id;
const audit = "| A01 `Panel.tsx:1` | Save | MISSING | Missing ID | No write |";
const empty = { routes: {}, controls: {}, uiControls: {}, knownGaps: {} };
const baseline = { ...empty, knownGaps: { [id]: "A01" } };
const mapped = { ...empty, uiControls: { [id]: "tool:save" } };

function check(candidate: unknown, base: unknown = empty, controls: UiControl[] = [control!]) {
  return checkStrictParity({
    file: candidate, base, routes: [], toolIds: new Set(),
    controls: {
      sources: new Map(), tools: new Map([["save", { surfaces: ["server"] }], ["unwired", { surfaces: [] }]]),
      ui: { controls, audit, desktopTools: new Set(["site_open"]) },
    },
  }).problems;
}

test("discovery distinguishes duplicate, changed, newly added and line-shifted controls", () => {
  const source = "<button onClick={save}>Save</button>";
  assert.equal(scanUiControls({ file, source: "\n" + source })[0]?.id, id);
  const pair = scanUiControls({ file, source: `<>${source}${source}</>` });
  assert.equal(pair.length, 2);
  assert.match(check(mapped, mapped, pair).join(), /missing UI control/);
  const changed = scanUiControls({ file, source: source.replace("save", "publish") });
  assert.match(check(mapped, mapped, changed).join(), /stale UI control.*missing UI control/);
  assert.deepEqual(check(mapped), []);
});

test("native, shared, role, DOM, keyboard and desktop menu actions are discovered", () => {
  const source = `// <button>comment</button>
    const view = <><input type="hidden"/><button disabled/><select/><textarea/><a href="/"/>
      <div role="switch"/><Panel onArchive={archive} onCancel={close}/></>;
    document.createElement("button");
    document.addEventListener("keydown", handler);
    const menu = [{ label: "Open", click: open }, { role: "windowMenu" }];`;
  const controls = scanUiControls({ file: "apps/desktop/src/menu.tsx", source });
  assert.equal(controls.length, 10);
  assert.equal(check(empty, empty, controls).length, 10);
});

test("an exemption needs a human reason and an action needs a wired tool on its own surface", () => {
  for (const category of ["", "chatless:", "chatless:ui-only", "chatless:password  ", "tool:", "tool:unknown", "tool:unwired", "tool:site_open"]) {
    assert.equal(check({ ...empty, uiControls: { [id]: category } }).length, 1, category);
  }
  assert.deepEqual(check({ ...empty, uiControls: { [id]: "chatless:password must be entered by the owner" } }), []);
  for (const app of ["desktop", "site-chat"]) {
    const local = id.replace("/admin/", `/${app}/`);
    const controls = [{ id: local, line: 1 }];
    assert.match(check({ ...empty, uiControls: { [local]: "tool:save" } }, empty, controls).join(), /unavailable/);
    if (app === "desktop") assert.deepEqual(check({ ...empty, uiControls: { [local]: "tool:site_open" } }, empty, controls), []);
  }
});

test("only exact reviewed exceptions survive strict mode and a fix retires its exception", () => {
  assert.deepEqual(check(baseline, baseline), []);
  const desktopId = id.replace("/admin/", "/desktop/");
  const wrongSurface = { ...empty, knownGaps: { [desktopId]: "A01" } };
  assert.match(check(wrongSurface, wrongSurface, [{ id: desktopId, line: 1 }]).join(), /invalid audit row/);
  assert.deepEqual(check(mapped, baseline), []);
  assert.match(check(baseline, mapped).join(), /new UI gap/);
  assert.match(check(baseline, { controls: {}, routes: {} }).join(), /reviewed UI gaps/);
  assert.match(check({ ...baseline, uiControls: mapped.uiControls }, baseline).join(), /conflicting/);
  assert.match(check({ ...baseline, knownGaps: { [id]: "A99" } }, baseline).join(), /invalid audit row.*new UI gap/);
  assert.match(check({ ...empty, knownGaps: [] }).join(), /knownGaps objects/);
  assert.match(check(baseline, baseline, []).join(), /stale UI control/);
});

test("the checked-in control inventory matches all three source trees and audit rows", async () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const parity = JSON.parse(readFileSync(new URL("../../parity/route-tool-parity.json", import.meta.url), "utf8")) as ParityFile;
  const rows = readFileSync(new URL("../../audits/2026-12-11-ai-parity.md", import.meta.url), "utf8");
  const desktop = await import(new URL("../../../apps/desktop/src/sites-mcp-tools.ts", import.meta.url).href);
  const descriptors: { name: string }[] = desktop.describeSitesMcpTools({});
  // The CLI checks the live admin registry. Keep this unit fixture independent of server startup.
  const ids = Object.values(parity.routes).flatMap(entry => entry.tools ?? []);
  for (const entry of Object.values(parity.controls!)) if (entry.toolId) ids.push(entry.toolId);
  const tools = new Map(ids.map(name => [name, { surfaces: ["server"] }]));
  const ui = { controls: discoverUiControls({ root }), audit: rows, desktopTools: new Set(descriptors.map(tool => tool.name)) };
  const candidate = { ...empty, uiControls: parity.uiControls, knownGaps: parity.knownGaps };
  const result = checkStrictParity({ routes: [], file: candidate, base: candidate, toolIds: new Set(), controls: { sources: new Map(), tools, ui } });
  assert.deepEqual(result.problems, []);
});
