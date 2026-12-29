import { isLoopbackPeerAddress } from "@jini-ai/core/net";
import type { Request, Response } from "express";
import { escapeHtml } from "@jini-ai/core/text";
import type { SiteListener } from "../../runtime/boot/site-listener-origin.js";

/** What a person reads when the admin's front page is refused. Programs keep the JSON refusal. */
type Copy = { title: string; body: string; button?: string };

function copyFor({ bound, status }: { bound: SiteListener; status: number }): Copy {
  if (!isLoopbackPeerAddress({ address: bound.address })) {
    return {
      title: "The admin only opens on this computer's own address",
      body: "This site is being served to other devices on your network, and the admin is not available there. Start the site on localhost, then open the admin from that address.",
    };
  }
  if (status === 503) {
    return { title: "The admin is not ready yet", body: "The site is still starting. Wait a moment, then try again.", button: "Try again" };
  }
  return {
    title: "Open the admin from here",
    body: "This page was opened from another website or address, so Tovu stopped it. Nothing was changed. Reloading will not help. Use the button instead.",
    button: "Open the admin",
  };
}

/** True for a person opening the page in a browser tab; scripts and assets do not ask for HTML. */
export function wantsRefusalPage({ req }: { req: Request }, _options = {}): boolean {
  return (req.method === "GET" || req.method === "HEAD") && Boolean(req.headers.accept?.includes("text/html"));
}

const LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i;

/**
 * Where to send a person who opened the admin at this computer's other name (127.0.0.1 for
 * localhost). Admission checks the new request in full, so a link from another site is still refused
 * there. Only a loopback name moves, and only to the listener's own address.
 */
export function listenerAddressFor({ req, bound }: { req: Request; bound: SiteListener }, _options = {}): string | undefined {
  const asked = req.headers.host?.toLowerCase();
  if (!asked || !LOOPBACK_HOST.test(asked) || !isLoopbackPeerAddress({ address: bound.address })) return undefined;
  return asked === new URL(bound.origin).host ? undefined : new URL(req.originalUrl, bound.origin).href;
}

/**
 * The button is a same-origin link, which admission accepts, so another site must never be able to
 * frame this page and borrow the click. The address is the listener's own, never the Host header's.
 */
export function sendLocalRefusalPage(
  { res, status, bound }: { res: Response; status: number; bound: SiteListener },
  _options = {},
): void {
  const { title, body, button } = copyFor({ bound, status });
  const address = escapeHtml({ text: `${bound.origin}/admin/` });
  const action = button
    ? `<p><a class="button" href="${address}">${button}</a></p><p>Or type this address in your browser: ${address}</p>`
    : "";
  res.status(status).set({
    "Cache-Control": "no-store",
    "Content-Security-Policy": "frame-ancestors 'none'",
    "X-Frame-Options": "DENY",
  }).type("html").send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1.5rem;color:#1c1c1e;background:#fff}
.button{display:inline-block;padding:.6rem 1.1rem;border-radius:.5rem;background:#1c1c1e;color:#fff;text-decoration:none}
</style></head><body><main><h1>${title}</h1><p>${body}</p>${action}</main></body></html>`);
}
