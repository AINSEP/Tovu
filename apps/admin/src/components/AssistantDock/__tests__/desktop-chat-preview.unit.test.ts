// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { openDesktopChatPreview } from "../desktop-chat-preview";

it("hands a same-site loopback preview to the desktop browser and leaves admin links alone", () => {
  const root = document.createElement("div");
  root.innerHTML = '<a href="http://127.0.0.1:4567/preview-home"><span>Preview</span></a><a href="/admin/pages">Pages</a>';
  const open = vi.fn(() => null);
  const location = { hostname: "127.0.0.1", origin: "http://127.0.0.1:4567" };
  root.addEventListener("click", (event) => openDesktopChatPreview({ event, root }, { location, open }));
  const preview = new MouseEvent("click", { bubbles: true, cancelable: true });
  const admin = new MouseEvent("click", { bubbles: true, cancelable: true });
  root.querySelector("span")!.dispatchEvent(preview);
  root.querySelector('a[href="/admin/pages"]')!.dispatchEvent(admin);
  expect(preview.defaultPrevented).toBe(true);
  expect(admin.defaultPrevented).toBe(false);
  expect(open).toHaveBeenCalledExactlyOnceWith("http://127.0.0.1:4567/preview-home", "_blank", "noopener,noreferrer");
});
