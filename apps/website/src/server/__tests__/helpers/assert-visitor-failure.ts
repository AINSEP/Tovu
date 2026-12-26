import assert from "node:assert/strict";

export function assertVisitorFailureHtml(
  { html, errorId }: { html: string; errorId: string },
  { message = "The site could not open this page." }: { message?: string } = {},
): void {
  assert.match(errorId, /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
  assert.equal(html, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Page unavailable</title></head><body><main><h1>${message}</h1><p>Reload this page. If the problem continues, report this error ID.</p><p>${errorId}</p></main></body></html>`);
}
