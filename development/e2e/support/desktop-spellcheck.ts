import type { ElectronApplication } from "@playwright/test";

type MenuItemLike = { label: string; click(): void };
type MenuLike = { items: MenuItemLike[]; closePopup(): void };
type SpellMenuState = { __spellMenu?: MenuLike; __misspelledWord?: string };
type GuestArgs = { app: ElectronApplication; guestId: number };

/** Observe the shipping native menu and type through Chromium's real input path. */
export function prepareSpellingEditor({ app }: { app: ElectronApplication }, _optional = {}): Promise<number> {
  return app.evaluate(async ({ webContents, Menu }) => {
    const guest = webContents.getAllWebContents().find((contents: { getType(): string; getURL(): string }) => contents.getType() === "webview" && /\/admin\//.test(contents.getURL()));
    if (!guest) throw new Error("Spelling fixture could not find the admin guest");
    // Observe the actual native menu; preserve its construction, popup and replacement calls.
    const state = globalThis as typeof globalThis & SpellMenuState;
    const build = Menu.buildFromTemplate.bind(Menu);
    Menu.buildFromTemplate = (template: Parameters<typeof build>[0]) => {
      const menu = build(template);
      state.__spellMenu = menu as unknown as MenuLike;
      return menu;
    };
    guest.on("context-menu", (_event: unknown, params: { misspelledWord: string }) => { state.__misspelledWord = params.misspelledWord; });
    await guest.executeJavaScript(`(() => {
      const editor = document.createElement('textarea');
      editor.id = 'e2e-spelling-editor'; editor.lang = 'en-US'; editor.spellcheck = true;
      editor.style.cssText = 'position:fixed;left:20px;top:20px;width:300px;height:100px;z-index:999999';
      document.body.append(editor); editor.focus();
    })()`);
    guest.focus();
    await guest.insertText("teh ");
    return guest.id;
  });
}

/** Open a fresh native menu on each poll so dictionary startup can complete. */
export async function inspectSpellingMenu({ app, guestId }: GuestArgs, _optional = {}) {
  return app.evaluate(async ({ webContents }, id) => {
    const guest = webContents.fromId(id);
    if (!guest) throw new Error("Spelling fixture admin guest closed before opening its context menu");
    const state = globalThis as typeof globalThis & SpellMenuState;
    state.__spellMenu?.closePopup();
    state.__spellMenu = undefined;
    state.__misspelledWord = undefined;
    guest.focus();
    // Session has no isWordMisspelled. The native event proves the guest's dictionary is ready.
    // Native context-menu events arrive asynchronously; never read the previous popup's result.
    await new Promise<void>(resolve => {
      guest.once("context-menu", () => resolve());
      guest.sendInputEvent({ type: "mouseDown", button: "right", x: 28, y: 28, clickCount: 1 });
      guest.sendInputEvent({ type: "mouseUp", button: "right", x: 28, y: 28, clickCount: 1 });
    });
    return { word: state.__misspelledWord, offersThe: state.__spellMenu?.items.some(item => item.label === "the") ?? false };
  }, guestId);
}

export function chooseSpellingSuggestion({ app }: { app: ElectronApplication }, _optional = {}): Promise<void> {
  return app.evaluate(() => {
    const menu = (globalThis as typeof globalThis & SpellMenuState).__spellMenu;
    const suggestion = menu?.items.find(item => item.label === "the");
    if (!suggestion) throw new Error("Native spelling menu omitted 'the'");
    suggestion.click();
    menu!.closePopup();
  });
}

export function spellingEditorValue({ app, guestId }: GuestArgs, _optional = {}): Promise<string | undefined> {
  return app.evaluate(({ webContents }, id) => webContents.fromId(id)?.executeJavaScript("document.querySelector('#e2e-spelling-editor').value"), guestId);
}
