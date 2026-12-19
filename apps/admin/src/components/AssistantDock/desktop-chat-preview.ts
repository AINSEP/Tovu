/** Open same-site loopback previews through the desktop window's browser handoff. */
export function openDesktopChatPreview(
  { event, root }: { event: MouseEvent; root: Element },
  { location = window.location, open = window.open.bind(window) }: {
    location?: Pick<Location, "hostname" | "origin">;
    open?: typeof window.open;
  } = {},
): void {
  if (location.hostname !== "127.0.0.1" || event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const url = previewUrl({ target: event.target, root, origin: location.origin });
  if (!url) return;
  event.preventDefault();
  open(url, "_blank", "noopener,noreferrer");
}

function previewUrl({ target, root, origin }: { target: EventTarget | null; root: Element; origin: string }): string | undefined {
  const link = target instanceof Element ? target.closest("a[href]") : null;
  if (!(link instanceof HTMLAnchorElement) || !root.contains(link)) return;
  if (!opensInPlace({ link })) return;
  const href = link.getAttribute("href");
  if (!href || href.startsWith("#")) return;
  const url = URL.parse(href, origin);
  if (!url || url.origin !== origin || /^\/(?:admin|api)(?:\/|$)/.test(url.pathname)) return;
  return url.href;
}

function opensInPlace({ link }: { link: HTMLAnchorElement }): boolean {
  return link.target !== "_blank" && !link.hasAttribute("download") && link.getAttribute("role") !== "button";
}
