import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test, { type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import type { ElectronApplication } from "@playwright/test";
import { chooseSpellingSuggestion, inspectSpellingMenu, prepareSpellingEditor, spellingEditorValue } from "../../e2e/support/desktop-spellcheck.ts";

type MenuLike = { items: { label: string; click(): void }[]; closePopup(): void };
type SpellState = typeof globalThis & { __spellMenu?: MenuLike; __misspelledWord?: string };

/** Execute the real main-process callbacks with a native-event fake, without loading Electron. */
function spellingHarness({ t }: { t: TestContext }) {
  const state = globalThis as SpellState;
  const previous = { menu: state.__spellMenu, word: state.__misspelledWord };
  delete state.__spellMenu;
  delete state.__misspelledWord;
  t.after(() => {
    Object.assign(state, { __spellMenu: previous.menu, __misspelledWord: previous.word });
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

/** Run the shipped renderer script against a small DOM and the main callback against Electron ports. */
function editorHarness({ t }: { t: TestContext }) {
  const state = globalThis as SpellState;
  const previous = { __spellMenu: state.__spellMenu, __misspelledWord: state.__misspelledWord };
  t.after(() => { Object.assign(state, previous); });
  const editor = { id: "", lang: "", spellcheck: false, style: { cssText: "" }, value: "",
    focus() { actions.push("editor.focus"); } };
  const actions: unknown[] = [];
  const elements: typeof editor[] = [];
  const document = {
    createElement(tag: string) { actions.push(["createElement", tag]); return editor; },
    body: { append(element: typeof editor) { elements.push(element); } },
    querySelector(selector: string) { assert.equal(selector, "#e2e-spelling-editor"); return elements[0]; },
  };
  const guest = Object.assign(new EventEmitter(), { id: 42,
    getType: () => "webview", getURL: () => "https://site.test/admin/",
    executeJavaScript: async (script: string) => runInNewContext(script, { document }),
    focus() { actions.push("guest.focus"); },
    async insertText(text: string) { actions.push(["insertText", text]); editor.value += text; },
  });
  const others = [
    { getType: () => "window", getURL: assert.fail },
    { getType: () => "webview", getURL: () => "https://site.test/public/" },
  ];
  const contents = { guests: [guest] };
  const built: MenuLike[] = [];
  const Menu = { buildFromTemplate(template: MenuLike["items"]) {
    assert.equal(this, Menu, "the native builder keeps its receiver");
    const menu = { items: template, closePopup() { actions.push("closePopup"); } };
    built.push(menu); return menu;
  } };
  const main = { Menu, webContents: {
    getAllWebContents: () => [...others, ...contents.guests],
    fromId: (id: number) => contents.guests.find(item => item.id === id),
  } };
  const app = { evaluate: async (fn: (electron: typeof main, id?: number) => unknown, id?: number) => fn(main, id) } as unknown as ElectronApplication;
  return { app, guest, editor, elements, actions, Menu, built, contents, state };
}

test("spellcheck preparation selects the admin webview, installs the editor and observes the native menu", async t => {
  const h = editorHarness({ t });
  const guestId = await prepareSpellingEditor({ app: h.app });
  assert.equal(guestId, 42);
  assert.deepEqual(h.actions, [["createElement", "textarea"], "editor.focus", "guest.focus", ["insertText", "teh "]]);
  assert.deepEqual(h.elements, [h.editor]);
  assert.equal(h.editor.id, "e2e-spelling-editor");
  assert.equal(h.editor.lang, "en-US");
  assert.equal(h.editor.spellcheck, true);
  assert.equal(h.editor.style.cssText, "position:fixed;left:20px;top:20px;width:300px;height:100px;z-index:999999");
  assert.equal(await spellingEditorValue({ app: h.app, guestId }), "teh ");
  const template = [{ label: "the", click() { h.editor.value = "the "; } }];
  const menu = h.Menu.buildFromTemplate(template);
  assert.equal(menu, h.built[0]);
  assert.equal(menu.items, template, "the native template is forwarded unchanged");
  assert.equal(h.state.__spellMenu, menu);
  h.guest.emit("context-menu", {}, { misspelledWord: "teh" });
  assert.equal(h.state.__misspelledWord, "teh");
  await chooseSpellingSuggestion({ app: h.app });
  assert.equal(await spellingEditorValue({ app: h.app, guestId }), "the ");
  assert.equal(h.actions.at(-1), "closePopup");
});

test("spellcheck preparation refuses a missing admin guest and value reads tolerate a closed guest", async t => {
  const h = editorHarness({ t });
  h.contents.guests = [];
  await assert.rejects(prepareSpellingEditor({ app: h.app }), { message: "Spelling fixture could not find the admin guest" });
  assert.deepEqual(h.actions, [], "failure must happen before creating or typing into an editor");
  assert.equal(await spellingEditorValue({ app: h.app, guestId: 42 }), undefined);
});

test("a native menu with no matching suggestion refuses replacement and leaves the editor unchanged", async t => {
  const h = spellingHarness({ t });
  h.fixture.suggestions = ["ten"];
  assert.deepEqual(await inspectSpellingMenu(h), { word: "teh", offersThe: false });
  await assert.rejects(chooseSpellingSuggestion(h), { message: "Native spelling menu omitted 'the'" });
  assert.equal(h.fixture.value, "teh ");
  assert.equal(h.fixture.closed, 0);
});
