import { expect, it } from "vitest";
import { DEFAULT_APPEARANCE, DEFAULT_INTERFACE, DEFAULT_LOCALE } from "../admin-settings-defaults";

// Tovu policy stays here; reusable codec and browser adapter cases moved to Jini.
it("keeps the owner-approved Tovu interface and appearance defaults", () => {
  expect(DEFAULT_INTERFACE).toEqual({ hideChatFabWhileOpen: true, wrapTabs: false, adminTheme: "classic" });
  expect(DEFAULT_APPEARANCE).toEqual({ theme: "light", accentColor: "#2563eb" });
  expect(DEFAULT_LOCALE).toBe("en");
});
