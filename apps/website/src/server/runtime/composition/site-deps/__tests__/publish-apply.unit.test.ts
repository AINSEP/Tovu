import assert from "node:assert/strict";
import { mock, test } from "node:test";

/**
 * @file The apply-port callbacks `composePublishContentApplyPort` builds itself: a replaced theme tree is
 * rescanned from the site's own themes root, and a post rollback failure is reported with its diagnostic.
 * The apply-port factories are recorders so the deps handed to them can be called directly.
 */

const seen: Record<string, Record<string, unknown>> = {};
const rescans: unknown[] = [];
const applyPort = await import("../../../../../features/publish-content/apply-port.js");
mock.module(new URL("../../../../../features/publish-content/apply-port.js", import.meta.url).href, { namedExports: { ...applyPort,
  createPublishContentApplyPort: (input: Record<string, unknown>) => { seen.port = input; return { port: "apply" }; } } });
const theme = await import("../../../../../features/theme/index.js");
mock.module(new URL("../../../../../features/theme/index.js", import.meta.url).href, { namedExports: { ...theme, rescanThemes: (input: unknown) => { rescans.push(input); } } });
const contentPorts = await import("../../content-publish-ports.js");
mock.module(new URL("../../content-publish-ports.js", import.meta.url).href, { namedExports: { ...contentPorts, buildContentPublishPorts: () => ({ "content-type": { built: true } }) } });

const { composePublishContentApplyPort } = await import("../publish-apply.js");
type Required = Parameters<typeof composePublishContentApplyPort>[0];

/** Each compose starts with empty recorders, so a test never reads a previous test's deps, port or rescans. */
function resetRecorders(): void {
  for (const key of Object.keys(seen)) delete seen[key];
  rescans.length = 0;
}

function compose() {
  resetRecorders();
  const siteThemes = { themes: "site" };
  const seedHash = async () => "seed";
  const result = composePublishContentApplyPort({ workspaceId: "ws-1", siteThemes, resolvedThemesDir: "/site/themes", publishContentSeedHash: seedHash,
    identity: { authorize: () => true }, trashRepo: {}, trash: {} } as unknown as Required);
  assert.ok(seen.port !== undefined, "the apply-port constructor was not called");
  const ports = (seen.port.publishContentDeps as Record<string, unknown>).ports as { "content-type": { built: boolean }; "theme-files": { themesDir: string; onReplaced: () => void }; post: { reportRollbackError: (message: string, diagnostic: string) => void } };
  return { result, ports, siteThemes, seedHash };
}

test("a replaced theme tree is rescanned from the site's own themes root into the site's theme catalog", () => {
  const { result, ports, siteThemes, seedHash } = compose();
  assert.equal(ports["theme-files"].themesDir, "/site/themes");
  assert.deepEqual(rescans, []);
  ports["theme-files"].onReplaced();
  assert.deepEqual(rescans, [{ themes: siteThemes, dir: "/site/themes" }]);
  assert.equal((rescans[0] as { themes: unknown }).themes, siteThemes);
  assert.deepEqual(result.publishContentApplyPort, { port: "apply" });
  assert.equal((seen.port.publishContentDeps as Record<string, unknown>).ports, ports);
  assert.deepEqual(ports["content-type"], { built: true });
  assert.equal(seen.port.getSeedHash, seedHash);
});

test("a post rollback failure is reported to the console with its message and diagnostic", t => {
  const errors = t.mock.method(console, "error", () => undefined);
  compose().ports.post.reportRollbackError("rollback failed", "post-9: row locked");
  assert.deepEqual(errors.mock.calls.map(c => c.arguments), [["rollback failed", "post-9: row locked"]]);
});
