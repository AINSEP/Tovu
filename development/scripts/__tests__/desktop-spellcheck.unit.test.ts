import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test, { type TestContext } from "node:test";
import type { ElectronApplication } from "@playwright/test";
import { JSDOM } from "jsdom";
import { chooseSpellingSuggestion, inspectSpellingMenu, prepareSpellingEditor, spellingEditorValue } from "../../e2e/support/desktop-spellcheck.ts";

type MenuLike = { items: { label: string; click(): void }[]; closePopup(): void };
type SpellState = typeof globalThis & { __spellMenu?: MenuLike; __misspelledWord?: string };

/** Execute the real main-process callbacks with a native-event fake, without loading Electron. */
function spellingHarness({ t }: { t: TestContext }, _optional = {}) {
  const state = globalThis as SpellState;
  const previous = { menu: state.__spellMenu, word: state.__misspelledWord };
  delete state.__spellMenu;
  delete state.__misspelledWord;
  t.after(() => {
    if (previous.menu === undefined) delete state.__spellMenu;
    else state.__spellMenu = previous.menu;
    if (previous.word === undefined) delete state.__misspelledWord;
    else state.__misspelledWord = previous.word;
  });
  const events = new EventEmitter();
  const input: string[] = [];
  const fixture = { word: "teh", suggestions: ["the"], value: "teh ", closed: 0, present: true, buildMenu: true };
  const guest = Object.assign(events, {
    // Session deliberately has no isWordMisspelled: that API belongs to renderer webFrame.
    session: {}, focus: () => { input.push("focus"); },
    sendInputEvent: ({ type }: { type: string }) => {
      input.push(type);
      if (type !== "mouseUp") return;
      queueMicrotask(() => {
        if (fixture.buildMenu) state.__spellMenu = {
          items: fixture.suggestions.map(label => ({ label, click: () => { fixture.value = `${label} `; } })),
          closePopup: () => { fixture.closed += 1; },
        };
        events.emit("context-menu", {}, { misspelledWord: fixture.word });
      });
    },
  });
  events.on("context-menu", (_event, params: { misspelledWord: string }) => { state.__misspelledWord = params.misspelledWord; });
  const main = { webContents: { fromId: (id: number) => fixture.present && id === 42 ? guest : undefined } };
  const app = { evaluate: async (fn: (electron: typeof main, id?: number) => unknown, id?: number) => fn(main, id) } as unknown as ElectronApplication;
  return { app, guestId: 42, fixture, input, events, state };
}

test("spellcheck polling uses the native menu when Session has no isWordMisspelled", async t => {
  const harness = spellingHarness({ t });
  assert.deepEqual(await inspectSpellingMenu(harness), { word: "teh", offersThe: true });
  assert.deepEqual(harness.input, ["focus", "mouseDown", "mouseUp"]);
  await chooseSpellingSuggestion(harness);
  assert.equal(harness.fixture.value, "the ");
  assert.equal(harness.fixture.closed, 1);
});

test("spellcheck polling reopens the menu after the dictionary becomes ready", async t => {
  const harness = spellingHarness({ t });
  harness.fixture.word = "";
  harness.fixture.suggestions = [];
  assert.deepEqual(await inspectSpellingMenu(harness), { word: "", offersThe: false });
  harness.fixture.word = "teh";
  harness.fixture.suggestions = ["the"];
  assert.deepEqual(await inspectSpellingMenu(harness), { word: "teh", offersThe: true });
  assert.equal(harness.fixture.closed, 1, "close the earlier popup before another right click");
  assert.equal(harness.events.listenerCount("context-menu"), 1, "polling leaves only the fixture observer");
});

test("spellcheck polling cannot reuse a stale suggestion when the next menu has none", async t => {
  const harness = spellingHarness({ t });
  assert.deepEqual(await inspectSpellingMenu(harness), { word: "teh", offersThe: true });
  harness.fixture.word = "";
  harness.fixture.suggestions = [];
  harness.fixture.buildMenu = false;
  assert.deepEqual(await inspectSpellingMenu(harness), { word: "", offersThe: false });
  await assert.rejects(chooseSpellingSuggestion(harness), /Native spelling menu omitted 'the'/);
  assert.equal(harness.fixture.value, "teh ");
});

test("spellcheck polling reports a guest that closed before the context menu", async t => {
  const harness = spellingHarness({ t });
  harness.fixture.present = false;
  await assert.rejects(inspectSpellingMenu(harness), /admin guest closed before opening its context menu/);
});

test("spellcheck suggestions require the exact label and leave other menu items untouched", async t => {
  const h = spellingHarness({ t });
  h.fixture.suggestions = ["then", "The", "other"];
  assert.deepEqual(await inspectSpellingMenu(h), { word: "teh", offersThe: false });
  await assert.rejects(chooseSpellingSuggestion(h), { name: "Error", message: "Native spelling menu omitted 'the'" });
  assert.equal(h.fixture.value, "teh ");
  assert.equal(h.fixture.closed, 0);
  h.fixture.suggestions = ["then", "the", "other"];
  assert.deepEqual(await inspectSpellingMenu(h), { word: "teh", offersThe: true });
  await chooseSpellingSuggestion(h);
  assert.equal(h.fixture.value, "the ");
  assert.equal(h.fixture.closed, 2, "close the previous popup on polling and the selected popup on choice");
});

/** Run renderer scripts in a DOM; keep Electron's guest and native menu as explicit boundaries. */
function editorHarness({ t }: { t: TestContext }, _optional = {}) {
  const { state } = spellingHarness({ t });
  const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const calls: string[] = [];
  const fixture = { present: true };
  const guest = Object.assign(new EventEmitter(), {
    id: 42, getType: () => "webview", getURL: () => "http://localhost:3000/admin/posts",
    executeJavaScript: async (script: string) => { calls.push("script"); return dom.window.eval(script); },
    focus: () => { calls.push("focus"); },
    insertText: async (text: string) => {
      const editor = dom.window.document.activeElement;
      assert.ok(editor instanceof dom.window.HTMLTextAreaElement, "typing requires the focused editor");
      calls.push(`insert:${text}`); editor.value += text;
    },
  });
  const Menu = { buildFromTemplate(template: MenuLike["items"]): MenuLike {
    assert.equal(this, Menu, "Electron's menu factory must retain its receiver");
    return { items: template, closePopup: () => { calls.push("close"); } };
  } };
  const main = { Menu, webContents: {
    getAllWebContents: () => [
      { getType: () => "window", getURL: guest.getURL },
      { getType: () => "webview", getURL: () => "http://localhost/public/" },
      ...(fixture.present ? [guest] : []),
    ],
    fromId: (id: number) => fixture.present && id === 42 ? guest : undefined,
  } };
  const app = { evaluate: async (fn: (electron: typeof main, id?: number) => unknown, id?: number) => fn(main, id) } as unknown as ElectronApplication;
  return { app, guestId: 42, dom, calls, fixture, guest, Menu, state };
}

test("spelling setup selects the admin webview, types in its editor and observes the actual menu", async t => {
  const h = editorHarness({ t });
  assert.equal(await prepareSpellingEditor(h), 42);
  const editor = h.dom.window.document.querySelector("#e2e-spelling-editor");
  assert.ok(editor instanceof h.dom.window.HTMLTextAreaElement);
  assert.equal(editor.lang, "en-US");
  assert.equal(editor.spellcheck, true);
  assert.equal(h.dom.window.document.activeElement, editor);
  assert.deepEqual(h.calls, ["script", "focus", "insert:teh "]);
  assert.equal(await spellingEditorValue(h), "teh ");
  const items = [{ label: "the", click: () => { editor.value = "the "; } }];
  const menu = h.Menu.buildFromTemplate(items);
  assert.equal(menu.items, items, "observing must preserve Electron's actual menu");
  assert.equal(h.state.__spellMenu, menu);
  h.guest.emit("context-menu", {}, { misspelledWord: "teh" });
  assert.equal(h.state.__misspelledWord, "teh");
  await chooseSpellingSuggestion(h);
  assert.equal(await spellingEditorValue(h), "the ");
  assert.deepEqual(h.calls, ["script", "focus", "insert:teh ", "script", "close", "script"]);
});

test("spelling setup refuses a missing admin guest before executing renderer code or typing", async t => {
  const h = editorHarness({ t });
  h.fixture.present = false;
  await assert.rejects(prepareSpellingEditor(h), { name: "Error", message: "Spelling fixture could not find the admin guest" });
  assert.deepEqual(h.calls, []);
  assert.equal(h.dom.window.document.body.children.length, 0);
});

test("spelling readback follows the requested guest and returns undefined after it closes", async t => {
  const h = editorHarness({ t });
  await prepareSpellingEditor(h);
  h.calls.length = 0;
  assert.equal(await spellingEditorValue({ app: h.app, guestId: 99 }), undefined);
  assert.deepEqual(h.calls, []);
  h.fixture.present = false;
  assert.equal(await spellingEditorValue(h), undefined);
  assert.deepEqual(h.calls, []);
});
