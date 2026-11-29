/**
 * @file Behavioural tests for `SiteGrid.hooks.ts`'s pure rules. That the card actually routes its
 * keys through them is pressed on the rendered card in `SiteGrid.jsdom.test.ts`. Run by the
 * `*.test.ts` half of this package's `test` script — see `App.hooks.test.ts`'s header for how that
 * resolves `tsx`.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { cardOpenClass, databaseLabel, isCardOpenable, siteCardParentFolder, siteCardTone } from "./SiteGrid.hooks.js";
import { isCardOpenKey, cardOpenProps, closeMenuThen, duplicateDisplayNames } from "@jini-ai/ui/site-card";
import type { SiteRecord } from "../contracts/project.js";

/** Stand-ins for the two DOM nodes involved. Identity is all `isCardOpenKey` compares, so plain
 *  objects are a truthful model of it and no DOM is needed. */
const card = { id: "the <article> card" } as unknown as EventTarget;
// Named generically rather than after one control: the bug this guards against reaches any
// descendant of the card — the delete button originally, and the ⋮ trigger and its menu items
// (including the delete entry that moved inside the menu) equally today.
const descendantControl = { id: "a descendant <button>, e.g. the ⋮ trigger or a menu item" } as unknown as EventTarget;

test("Enter or Space on the card itself opens the project", () => {
  assert.equal(isCardOpenKey({ key: "Enter", target: card, currentTarget: card }), true);
  assert.equal(isCardOpenKey({ key: " ", target: card, currentTarget: card }), true);
});

test("any other key on the card does nothing", () => {
  for (const key of ["Tab", "Escape", "a", "ArrowDown", "Delete", "Backspace"]) {
    assert.equal(isCardOpenKey({ key, target: card, currentTarget: card }), false, key);
  }
});

test("Enter or Space on a control INSIDE the card does not open the project", () => {
  // The defect this originally caught. The control is a descendant of the card, so its keydown
  // bubbles to the card's handler; unguarded, that handler called `preventDefault()` — cancelling
  // the click the browser was about to synthesize from the key — and opened the project underneath
  // it. Keyboard users could not reach that control's own behaviour at all. Still exactly as true
  // for the ⋮ trigger and its menu items (delete included, now that it lives in the menu) as it was
  // for the delete button this test was first written against.
  assert.equal(isCardOpenKey({ key: "Enter", target: descendantControl, currentTarget: card }), false);
  assert.equal(isCardOpenKey({ key: " ", target: descendantControl, currentTarget: card }), false);
});

test("a menu entry closes the menu BEFORE running its action", () => {
  // Acting first would leave an open menu floating over whatever the action changed.
  const calls: string[] = [];
  const choose = closeMenuThen({ setOpen: (open) => calls.push(`setOpen:${open}`) });
  const onClick = choose({ act: () => calls.push("act") });
  assert.equal(calls.length, 0, "building an entry's handler must run nothing");
  onClick();
  assert.deepEqual(calls, ["setOpen:false", "act"]);
});

test("every entry built from one closeMenuThen runs only its own action", () => {
  const calls: string[] = [];
  const choose = closeMenuThen({ setOpen: (open) => calls.push(`setOpen:${open}`) });
  const rename = choose({ act: () => calls.push("rename") });
  const start = choose({ act: () => calls.push("start") });
  start();
  rename();
  assert.deepEqual(calls, ["setOpen:false", "start", "setOpen:false", "rename"]);
});

test("a card whose folder is missing does not open — there is no site to start there", () => {
  const record = (fields: Partial<SiteRecord>) => ({ status: "stopped", folderMissing: false, ...fields }) as SiteRecord;
  assert.equal(isCardOpenable({ project: record({}), confirming: false }), true);
  assert.equal(isCardOpenable({ project: record({ folderMissing: true }), confirming: false }), false);
});

test("cardOpenProps opens only for accepted keys on the card and leaves descendant controls alone", () => {
  for (const [key, target, expected] of [
    ["Enter", card, 1], [" ", card, 1], ["Escape", card, 0],
    ["Enter", descendantControl, 0], [" ", descendantControl, 0],
  ] as const) {
    let opened = 0;
    let prevented = 0;
    const props = cardOpenProps({ openable: true, onOpen: () => opened++ });
    assert.equal(props.role, "button");
    assert.equal(props.tabIndex, 0);
    props.onKeyDown!({ key, target, currentTarget: card, preventDefault: () => prevented++ });
    assert.equal(opened, expected, key);
    assert.equal(prevented, expected, key);
  }
  let opened = 0;
  cardOpenProps({ openable: true, onOpen: () => opened++ }).onClick!();
  assert.equal(opened, 1);
  assert.deepEqual(cardOpenProps({ openable: false, onOpen: () => opened++ }), { role: undefined, tabIndex: undefined, onClick: undefined, onKeyDown: undefined });
  assert.equal(opened, 1);
});

// This directly exercises the extracted affordance; it fails before the helper exists.
test("the open-affordance class is absent for every inert card", () => {
  for (const [status, folderMissing, overlay, expected] of [
    ['running', false, false, 'is-openable'], ['stopped', false, false, 'is-openable'],
    ['blocked', false, false, ''], ['provisioning', false, false, ''],
    ['running', true, false, ''], ['running', false, true, ''],
  ] as const) {
    const project = { status, folderMissing } as SiteRecord;
    assert.equal(cardOpenClass({ openable: isCardOpenable({ project, confirming: overlay }) }), expected);
  }
});

test("databaseLabel names the provisioned database, an operator's own label, or the custom category", () => {
  const withDatabase = (database: SiteRecord["database"]) => ({ database }) as SiteRecord;
  assert.equal(databaseLabel(withDatabase({ kind: "sqlite" } as SiteRecord["database"])), "SQLite");
  assert.equal(databaseLabel(withDatabase({ kind: "supabase" } as SiteRecord["database"])), "Supabase");
  assert.equal(databaseLabel(withDatabase({ kind: "custom", label: "Neon" } as SiteRecord["database"])), "Neon");
  assert.equal(databaseLabel(withDatabase({ kind: "custom" } as SiteRecord["database"])), "Custom DB provider");
});

test("siteCardTone: running is green, both transitions are busy, a failure warns, the rest are neutral", () => {
  assert.equal(siteCardTone({ status: "running" }), "running");
  assert.equal(siteCardTone({ status: "starting" }), "busy");
  assert.equal(siteCardTone({ status: "stopping" }), "busy");
  assert.equal(siteCardTone({ status: "failed" }), "warning");
  assert.equal(siteCardTone({ status: "stopped" }), "neutral");
});

test("duplicateDisplayNames: only names more than one site has", () => {
  const projects = ["Bakery", "Cafe", "Bakery", "Bakery"].map((displayName) => ({ displayName }));
  assert.deepEqual([...duplicateDisplayNames({ projects })], ["Bakery"]);
  assert.deepEqual([...duplicateDisplayNames({ projects: [] })], []);
});

test("siteCardParentFolder shows the parent folder in the saved spelling, ignoring trailing separators", () => {
  const parent = (installDir: string) => siteCardParentFolder({ installDir });
  assert.equal(parent("/Users/me/Sites/blog"), "/Users/me/Sites");
  assert.equal(parent("/Users/me/Sites/blog//"), "/Users/me/Sites");
  assert.equal(parent("//Users//me//blog"), "//Users//me");
  assert.equal(parent("C:\\Sites\\blog\\"), "C:\\Sites");
  assert.equal(parent("/blog"), "/");
});

test("siteCardParentFolder keeps a bare folder name, and shows the root for an empty or root path", () => {
  const parent = (installDir: string) => siteCardParentFolder({ installDir });
  assert.equal(parent("blog"), "blog");
  assert.equal(parent(""), "/");
  assert.equal(parent("/"), "/");
});
