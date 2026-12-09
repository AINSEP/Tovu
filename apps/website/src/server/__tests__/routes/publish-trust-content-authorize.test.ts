import type { PublishTrustContext } from "#src/server/inbound/admin-http/publish-trust-auth";
import assert from "node:assert/strict";
import test from "node:test";

import { buildGatewayDeps } from "#src/contracts/core/gated-mutations/composition";
import type { GatewayDeps } from "#src/contracts/core/gated-mutations/gateway";
import { withGrantAuthorize, withGrantContentAuthorize } from "#src/server/inbound/admin-http/publish-trust-auth";

/**
 * @file Bounded publish-trust apply authorization.
 *
 * This is deliberately a test of the per-type apply authorization rather than the handshake: a
 * session is allowed to carry `publish_content.apply` for a grant that names only some content
 * types. The common `content.write` permission is too coarse on its own, so the attenuation must
 * retain the type narrowing at this call site.
 */

type Authorize = (params: { permission: string; entityType?: string; publishType?: string }) => Promise<{ allowed: boolean; reason: string }>;

function publishingGrant({ entityTypes }: { entityTypes: readonly string[] }, _optional: Record<string, never> = {}): PublishTrustContext {
  return { sourceInstallationId: "source-install", capabilities: ["publish_content.apply"], entityTypes, generation: 1 };
}

// Pins publish-trust-auth.ts:352 — human ceremony deps retain identity; publishing deps deny content.write.
test("ceremony authorization preserves the human deps bag and replaces it only for a publishing context", async () => {
  const ordinaryAuthorize: GatewayDeps["authorize"] = async ({ permission }) => {
    assert.equal(permission, "content.write");
    return { allowed: true, reason: "ordinary RBAC grant" };
  };
  const deps = buildGatewayDeps({ authorize: ordinaryAuthorize, clock: { nowMs: () => 0 }, idGen: { newId: () => "unused" } });

  const human = withGrantAuthorize({ grant: null, deps });

  assert.equal(human, deps);
  assert.equal(human.authorize, ordinaryAuthorize);
  assert.deepEqual(await human.authorize({ principalId: "human-owner", workspaceId: "workspace-local", permission: "content.write" }), {
    allowed: true,
    reason: "ordinary RBAC grant",
  });

  const publishing = withGrantAuthorize({ grant: publishingGrant({ entityTypes: ["post"] }), deps });

  assert.notEqual(publishing, deps);
  assert.notEqual(publishing.authorize, ordinaryAuthorize);
  assert.deepEqual(await publishing.authorize({ principalId: "pub:source-install", workspaceId: "workspace-local", permission: "content.write" }), {
    allowed: false,
    reason: "'content.write' is outside this publishing grant",
  });
  assert.equal(deps.authorize, ordinaryAuthorize);
});

// Pins publish-trust-auth.ts:399 — human APPLY deps and their authorize function retain identity.
test("content authorization returns the identical human deps bag and original authorize function", async () => {
  const ordinaryAuthorize: Authorize = async ({ permission, publishType }) => {
    assert.equal(permission, "content.write");
    assert.equal(publishType, "post");
    return { allowed: true, reason: "ordinary RBAC grant" };
  };
  const deps = { authorize: ordinaryAuthorize };

  const result = withGrantContentAuthorize({ grant: null, deps, typePermissions: new Map([["post", ["content.write"]]]) });

  assert.equal(result, deps);
  assert.equal(result.authorize, ordinaryAuthorize);
  assert.deepEqual(await result.authorize({ permission: "content.write", publishType: "post" }), {
    allowed: true,
    reason: "ordinary RBAC grant",
  });
});

test("a publishing grant authorizes only the registered entity types it names", async () => {
  const ordinaryAuthorize: Authorize = async () => ({
    allowed: true,
    reason: "ordinary RBAC grant",
  });
  const deps = { authorize: ordinaryAuthorize };
  const authorize = withGrantContentAuthorize({ grant: publishingGrant({ entityTypes: ["post"] }), deps, typePermissions: new Map([
      ["post", ["content.post.write"]],
      ["media", ["content.media.write"]],
    ]) }).authorize;

  assert.ok(authorize, "publishing context must replace the ordinary authorization function");

  const refused = await authorize({ permission: "content.media.write", publishType: "media" });
  assert.deepEqual(refused, {
    allowed: false,
    reason: "this publishing grant does not cover 'media'",
  });

  const allowed = await authorize({ permission: "content.post.write", publishType: "post" });
  assert.deepEqual(allowed, {
    allowed: true,
    reason: "granted by the publishing grant for 'post'",
  });
});

// The type is the registry's `publishType` stamp, never the domain's own `entityType`: a form's write
// says `form_definition`, and reading that refused every form on live (2026-09-26).
test("a publishing grant answers by the publish-type stamp, and refuses what no registered type declares", async () => {
  const deps = { authorize: (async () => ({ allowed: true, reason: "ordinary RBAC grant" })) as Authorize };
  const authorize = withGrantContentAuthorize({ grant: publishingGrant({ entityTypes: ["form"] }), deps, typePermissions: new Map([["form", ["admin.forms.manage"]]]) }).authorize!;

  assert.deepEqual(await authorize({ permission: "admin.forms.manage", entityType: "form_definition", publishType: "form" }), {
    allowed: true,
    reason: "granted by the publishing grant for 'form'",
  });
  assert.deepEqual(await authorize({ permission: "admin.forms.manage", entityType: "form" }), {
    allowed: false,
    reason: "'admin.forms.manage' is outside this publishing grant",
  });
  assert.deepEqual(await authorize({ permission: "admin.users.manage", publishType: "form" }), {
    allowed: false,
    reason: "'admin.users.manage' is not a permission 'form' publishes with",
  });
  assert.deepEqual(await authorize({ permission: "admin.forms.manage", publishType: "forms" }), {
    allowed: false,
    reason: "'forms' is not a registered publish type",
  });
});

// F6 fix wave (L12 Stryker top-1, publish-trust-auth.ts:423): a raw backstop type is applied only when
// the grant opts in with publish_content.backstop. Each case breaks exactly one clause of the allow.
function publishingGrantWithCapabilities(
  { capabilities, entityTypes }: Pick<PublishTrustContext, "capabilities" | "entityTypes">,
  _optional: Record<string, never> = {},
): PublishTrustContext {
  return { sourceInstallationId: "source-install", capabilities, entityTypes, generation: 1 };
}
const RAW_TYPES = new Map([["raw-row", ["content.write"]], ["raw-file", ["media.write"]], ["post", ["content.write"]]]);
const humanAuthorize: Authorize = async () => assert.fail("a publishing request must never reach the human authorize");

test("explicit ceremony grants allow their capabilities and deny human permissions without changing the host bag", async () => {
  const deps = buildGatewayDeps({ authorize: humanAuthorize, clock: { nowMs: () => 0 }, idGen: { newId: () => "unused" } });
  const grant: PublishTrustContext = { sourceInstallationId: 'source-install', capabilities: ['publish_content.read'], entityTypes: ['post'], generation: 2 };
  assert.strictEqual(withGrantAuthorize({ grant: null, deps }, {}), deps);
  const bounded = withGrantAuthorize({ grant, deps }, {});
  assert.notStrictEqual(bounded, deps);
  assert.strictEqual(deps.authorize, humanAuthorize);
  for (const [permission, allowed, reason] of [
    ['publish_content.read', true, 'granted by the publishing grant'],
    ['publish_content.apply', false, "'publish_content.apply' is outside this publishing grant"],
    ['content.write', false, "'content.write' is outside this publishing grant"],
  ] as const) {
    assert.deepEqual(await bounded.authorize({ principalId: 'pub:source-install', workspaceId: 'workspace-local', permission }), { allowed, reason });
  }
});

test("explicit content grants preserve ordinary deps and refuse writes after apply is withdrawn", async () => {
  const deps = { authorize: humanAuthorize };
  const typePermissions = new Map([['post', ['content.write']]]);
  const grant: PublishTrustContext = { sourceInstallationId: 'source-install', capabilities: ['publish_content.apply'], entityTypes: ['post'], generation: 2 };
  assert.strictEqual(withGrantContentAuthorize({ grant: null, deps, typePermissions }, {}), deps);
  const writing = withGrantContentAuthorize({ grant, deps, typePermissions }, {});
  assert.deepEqual(await writing.authorize({ permission: 'content.write', publishType: 'post' }), {
    allowed: true, reason: "granted by the publishing grant for 'post'",
  });
  const reading = withGrantContentAuthorize({ grant: { ...grant, capabilities: ['publish_content.read'] }, deps, typePermissions }, {});
  assert.deepEqual(await reading.authorize({ permission: 'content.write', publishType: 'post' }), {
    allowed: false, reason: "this publishing grant does not cover 'post'",
  });
  assert.strictEqual(deps.authorize, humanAuthorize);
});

for (const [entityType, permission] of [["raw-row", "content.write"], ["raw-file", "media.write"]] as const) {
  test(`${entityType}: allowed only with apply + backstop + the type named in the grant`, async () => {
    const decide = (capabilities: PublishTrustContext["capabilities"], entityTypes: readonly string[]) =>
      withGrantContentAuthorize({ grant: publishingGrantWithCapabilities({ capabilities, entityTypes }), deps: { authorize: humanAuthorize }, typePermissions: RAW_TYPES })
        .authorize({ permission, publishType: entityType });
    assert.deepEqual(await decide(["publish_content.apply", "publish_content.backstop"], [entityType]),
      { allowed: true, reason: `granted by the publishing grant for '${entityType}'` });
    const denied = { allowed: false, reason: `this publishing grant does not cover '${entityType}'` };
    assert.deepEqual(await decide(["publish_content.apply"], [entityType]), denied, "no backstop opt-in");
    assert.deepEqual(await decide(["publish_content.backstop"], [entityType]), denied, "backstop without apply");
    assert.deepEqual(await decide(["publish_content.apply", "publish_content.backstop"], ["post"]), denied, "type not named");
  });
}

test("an ordinary type needs no backstop opt-in, and a backstop opt-in never widens it to unnamed types", async () => {
  const decide = (capabilities: PublishTrustContext["capabilities"], entityTypes: readonly string[]) =>
    withGrantContentAuthorize({ grant: publishingGrantWithCapabilities({ capabilities, entityTypes }), deps: { authorize: humanAuthorize }, typePermissions: RAW_TYPES })
      .authorize({ permission: "content.write", publishType: "post" });
  assert.deepEqual(await decide(["publish_content.apply"], ["post"]), { allowed: true, reason: "granted by the publishing grant for 'post'" });
  assert.equal((await decide(["publish_content.apply", "publish_content.backstop"], ["raw-row"])).allowed, false);
  assert.equal((await decide(["publish_content.read"], ["post"])).allowed, false);
});
