import { afterEach, expect, it, vi } from "vitest";
import { MCP_UI_CARD_WRAPPER_SELECTOR, onTovuSecretRedacted, sidebarOwnsTitle } from "../shell-collaborators";

afterEach(() => { document.body.innerHTML = ""; });

it.each([
  ["/admin/sites", true],
  ["/admin/posts", false],
  [null, false],
] as const)("decides tooltip ownership for href %s", (href, ownsTitle) => {
  const link = document.createElement("a");
  if (href !== null) link.setAttribute("href", href);

  expect(sidebarOwnsTitle({ link })).toBe(ownsTitle);
});

it("scrolls Tovu's overflow wrapper around the one pending secret card into view when a secret is redacted", () => {
  const wrapper = document.createElement("div");
  wrapper.className = MCP_UI_CARD_WRAPPER_SELECTOR.slice(1);
  const card = document.createElement("div");
  card.setAttribute("data-agent-element", "mcp-ui-pending-secret-card-1");
  wrapper.append(card);
  document.body.append(wrapper);
  const wrapperScroll = vi.fn();
  const cardScroll = vi.fn();
  wrapper.scrollIntoView = wrapperScroll;
  card.scrollIntoView = cardScroll;

  onTovuSecretRedacted({ secretRedacted: true, count: 1 });

  expect(wrapperScroll).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
  expect(cardScroll).not.toHaveBeenCalled();
});
