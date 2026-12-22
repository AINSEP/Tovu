import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";

/**
 * @file The guard against a fourth occurrence of the staleness bug this pass fixed a fifth time
 * (taxonomy first, then posts/pages/media/forms/access-tokens): a list hook whose resource is
 * genuinely agent-writable but never adopts `useContentRefreshSubscription` — or has it deleted
 * later, in a refactor that touches the hook for an unrelated reason and drops the one line with no
 * compiler or test to catch it.
 *
 * ## Why this is a maintained checklist, not a discovery mechanism, and why it still earns its place
 *
 * `WIRED_HOOKS` below is hand-written, the same way `TAXONOMY_RESOURCE`/`POSTS_RESOURCE`/etc. are
 * hand-written constants rather than derived from some canonical list of "content resources" — no
 * such list exists in `apps/admin` today, and inventing a cross-cutting registry nobody but this test
 * maintains would be exactly the kind of unmaintained ceremony the dispatch brief for this pass
 * warned against building. A genuinely new agent-writable screen that forgets to add its hook to
 * `WIRED_HOOKS` passes this test silently — that gap is real, and worth stating plainly rather than
 * papering over with a check that only LOOKS complete.
 *
 * What this guard converts into a real, enforced regression is narrower but still worth having: EVERY
 * hook already known to need this subscription staying wired to it. Before this pass, that promise
 * existed only as a comment in `use-taxonomy.hooks.ts` and a behavioral test exercising ONE hook — a
 * second hook's subscription line could be deleted by an unrelated refactor (an import cleanup, a
 * lint-driven removal of an apparently-unused `useCallback`) and nothing would fail except a human
 * noticing a stale screen in production, which is the exact failure mode that shipped this bug twice
 * already. A syntax-tree call check against the hook's own source is a weak signal on its own — it cannot
 * prove the subscription is wired CORRECTLY, only that the call did not vanish — but it is a real,
 * cheap, always-run tripwire for the specific regression this pass is most likely to suffer, and each
 * hook already carries its OWN behavioral `describe("... — content refresh bus", ...)` suite (see
 * `use-posts.unit.test.ts` et al.) that proves correctness; this file only proves the wiring survives.
 *
 * Extending coverage: when a new admin list/detail hook starts reading state an agent tool can write,
 * add its resource constant to the feature's `rules.ts` (mirroring `TAXONOMY_RESOURCE`), wire
 * `useContentRefreshSubscription` in the hook, add its own behavioral suite, and add the hook's path
 * to {@link WIRED_HOOKS} below.
 *
 * An EDITOR (as opposed to a list) holding an unsaved working copy is a distinct case from every
 * hook above — a plain reload on any bus notification would clobber whatever the operator is mid-
 * typing. Those are wired through `use-external-entry-refresh.hooks.ts` instead (silent apply when
 * clean, a resolve-conflict notice when dirty), still via `useContentRefreshSubscription` underneath,
 * so they belong in this same tripwire. See that hook's own file header for a future editor to follow.
 */

const ADMIN_SRC = path.resolve(__dirname, "..", "..");

/** Every hook this pass wired, relative to `apps/admin/src`. */
const WIRED_HOOKS: readonly string[] = [
  // Taxonomy's list hook moved into `@jini-ai/admin`; its subscription is checked in the built
  // module this admin actually imports.
  "../node_modules/@jini-ai/admin/dist/screens/taxonomy/hooks/use-taxonomy.hooks.js",
  "../node_modules/@jini-ai/admin/dist/posts/hooks/use-posts.hooks.js",
  "features/pages/hooks/use-pages.hooks.ts",
  "features/plugins/hooks/use-plugins.hooks.ts",
  "features/plugins/hooks/use-agent-plugins.hooks.ts",
  "../node_modules/@jini-ai/admin/dist/screens/media/hooks/use-media.hooks.js",
  // Jini owns Forms list invalidation; the host port retains its filtered bus subscription.
  "integrations/jini-admin/forms-ports.ts",
  "../node_modules/@jini-ai/admin/dist/security/host/hooks/access-token-refresh.hooks.js",
  // Coverage-extension pass (see this file's own header "Extending coverage" note): Comments,
  // Database, Deployments, Redirects, Members, Widgets, Webhooks (admin's "integrations" feature),
  // and Recovery. Comments Settings, Deployment's Dockerfile tab, SEO (both screens), Themes (the
  // non-explore screens), and Recovery's own restore-flow wizard were deliberately left OUT of this
  // list — each either has no agent-writable field this hook exposes, or carries an editable
  // draft/uncontrolled form a bus-driven reload would clobber. See each excluded hook's own file
  // header (or, for ones never touched at all, `rules.ts`'s resource-constant doc in the sibling
  // feature) for the specific reason. Sites and Theme Explore were on that excluded list too, but
  // both have since adopted the subscription in source, so they are tripwired below rather than
  // excluded — the list must describe what the hooks actually do.
  // Jini owns the list lifecycle; the host event port retains the bus subscription.
  "integrations/jini-admin/redirects-ports.ts",
  // Jini owns the queue lifecycle; Tovu's event port is the surviving bus subscription.
  "integrations/jini-admin/comments-ports.ts",
  // Recovery owns restore points.
  "../node_modules/@jini-ai/devops/dist/deploy/react/hooks/use-static-export.hooks.js",
  "features/members/hooks/members-controller.hooks.ts",
  // Jini owns both list lifecycles; the resource-filtered host port retains their subscription.
  "integrations/jini-admin/widgets-ports.ts",
  "../node_modules/@jini-ai/integrations/dist/react/webhooks/hooks/use-integrations.hooks.js",
  // The package owns the Recovery read lifecycle; this host binding retains the bus subscription.
  "features/recovery/hooks/recovery-dependencies.hooks.ts",
  // Screen and sidebar share this read/subscription owner; Jini owns it (built output, read through
  // the package link) and subscribes itself, so the call is checked where it now lives.
  "../node_modules/@jini-ai/admin/dist/screens/sites/use-sites-snapshot.hooks.js",
  "features/themes/hooks/use-theme-explore.hooks.ts",
  // Editors wired through `use-external-entry-refresh.hooks.ts` (2026-09-16) — see this file's own
  // header note above for why these belong here despite holding an unsaved working copy.
  "../node_modules/@jini-ai/admin/dist/pages/hooks/page-editor-recovery.hooks.js",
];

/** Parse real calls, so commented-out subscriptions cannot satisfy the guard. */
const SUBSCRIPTION_NAMES = new Set(["useContentRefreshSubscriptionHook", "useContentRefreshSubscription", "subscribeToContentRefresh"]);

const publishedHooks: Readonly<Record<string, string>> = {
  "features/plugins/hooks/use-plugins.hooks.ts": "@jini-ai/admin/screens/plugins/hooks/use-plugins.hooks",
  "features/plugins/hooks/use-agent-plugins.hooks.ts": "@jini-ai/agent-plugins/react/use-agent-plugins.hooks",
};
const require = createRequire(import.meta.url);

describe("content-refresh coverage (staleness-bug guard)", () => {
  it.each(WIRED_HOOKS)("%s contains an executable content-refresh subscription call", (relativePath) => {
    const hostPath = path.join(ADMIN_SRC, relativePath);
    const owner = publishedHooks[relativePath];
    if (owner) {
      const host = ts.createSourceFile(hostPath, readFileSync(hostPath, "utf8"), ts.ScriptTarget.Latest, true);
      expect(host.statements.some((node) => ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === owner)).toBe(true);
    }
    const ownerPath = owner ? require.resolve(owner) : hostPath;
    const tree = ts.createSourceFile(ownerPath, readFileSync(ownerPath, "utf8"), ts.ScriptTarget.Latest, true);
    const calls: ts.CallExpression[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && (ts.isIdentifier(node.expression) || ts.isPropertyAccessExpression(node.expression)) && SUBSCRIPTION_NAMES.has(ts.isIdentifier(node.expression) ? node.expression.text : node.expression.name.text)) calls.push(node);
      ts.forEachChild(node, visit);
    };
    visit(tree);
    expect(calls.length).toBeGreaterThan(0);
  });
});
