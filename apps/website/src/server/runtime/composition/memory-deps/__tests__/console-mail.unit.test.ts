import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { memoryMemberMediaDeps } from "../route-deps/members-media-newsletter-forms.js";
import type { MemoryRootContext } from "../route-deps/context.js";

test("memory console mail prints the usable body, preferring text, including empty text and bodyless mail", async t => {
  const previousMode = process.env.TOVU_RUNTIME_MODE;
  t.after(() => {
    if (previousMode === undefined) delete process.env.TOVU_RUNTIME_MODE;
    else process.env.TOVU_RUNTIME_MODE = previousMode;
  });
  process.env.TOVU_RUNTIME_MODE = "local";
  t.mock.method(Date, "now", () => 1_791_504_000_000);
  const output = t.mock.method(console, "log", () => undefined);
  const { mailer } = memoryMemberMediaDeps({ newsletterKeyring: new InMemoryKeyring() } as unknown as MemoryRootContext);
  const message = { workspaceId: "mail-site", to: { email: "reader@example.test" }, from: { email: "sender@example.test" }, subject: 'Sign in "now"' };
  const options = { idempotencyKey: "console-preview", workspaceId: "mail-site", sourceContext: { module: "members" } };

  for (const [index, body] of [
    { text: "Follow https://example.test/signin?token=one", html: "<p>Unused HTML</p>" },
    { html: "<a href=\"https://example.test/confirm\">Confirm</a>" },
    { text: "", html: "<p>Not a fallback for empty text</p>" },
    {},
  ].entries()) {
    const result = await mailer.send({ ...message, ...body }, { ...options, idempotencyKey: `console-preview-${index}` });
    assert.equal(result.ok, true);
  }
  const prefix = String.raw`[mail:console] to=reader@example.test subject="Sign in \"now\""`;
  assert.deepEqual(output.mock.calls.map(call => call.arguments), [
    [`${prefix}\nFollow https://example.test/signin?token=one`],
    [`${prefix}\n<a href="https://example.test/confirm">Confirm</a>`],
    [`${prefix}\n`],
    [prefix],
  ]);
});
