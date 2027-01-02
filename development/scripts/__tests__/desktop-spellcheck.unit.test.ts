import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test, { type TestContext } from "node:test";
import type { ElectronApplication } from "@playwright/test";
import { chooseSpellingSuggestion, inspectSpellingMenu } from "../../e2e/support/desktop-spellcheck.ts";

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
