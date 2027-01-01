import type { ElectronApplication } from "@playwright/test";

type MenuLike = { items: { label: string; click(): void }[]; closePopup(): void };
type GuestArgs = { app: ElectronApplication; guestId: number };
type SpellState = typeof globalThis & { __misspelledWord?: string; __spellMenu?: MenuLike };

export function inspectSpellingMenu({ app, guestId }: GuestArgs, _optional = {}) {
  return app.evaluate(async ({ webContents }, id) => {
    const guest = webContents.fromId(id);
    if (!guest) throw new Error("Spelling fixture admin guest closed before opening its context menu");
    const state = globalThis as SpellState;
    state.__spellMenu?.closePopup();
    delete state.__spellMenu;
    delete state.__misspelledWord;
    guest.focus();
    // Native menu creation is asynchronous. Read this click's result, never the preceding popup.
    await new Promise<void>(resolve => {
      guest.once("context-menu", () => resolve());
      guest.sendInputEvent({ type: "mouseDown", button: "right", x: 28, y: 28, clickCount: 1 });
      guest.sendInputEvent({ type: "mouseUp", button: "right", x: 28, y: 28, clickCount: 1 });
    });
    // A matching menu stays open: the next step picks the suggestion from it.
    const current = globalThis as SpellState;
    return { word: current.__misspelledWord, offersThe: current.__spellMenu?.items.some(item => item.label === "the") ?? false };
  }, guestId);
}

export function chooseSpellingSuggestion({ app }: GuestArgs, _optional = {}) {
  return app.evaluate(() => {
    const menu = (globalThis as SpellState).__spellMenu;
    const suggestion = menu?.items.find(item => item.label === "the");
    if (!menu || !suggestion) throw new Error("Native spelling menu omitted 'the'");
    suggestion.click();
    menu.closePopup();
  });
}
