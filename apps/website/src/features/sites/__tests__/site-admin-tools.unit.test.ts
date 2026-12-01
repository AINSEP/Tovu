import assert from "node:assert/strict";
import test from "node:test";

import { ForbiddenError } from "@jini-ai/cms/core";
import type { ToolExecutionContext, ToolExecutionOptions, ToolRegistration } from "@jini-ai/core";

import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createSystemClock } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { composePluginCredentials } from "#src/server/runtime/composition/agent-plugin-service-ports";
import type { SiteListEntry } from "#src/platform/site-dir/index";

import type { SitesToolDeps } from "../deps.js";
import { SITE_SWITCH_RESTART_INSTRUCTIONS, SITE_SWITCH_RESTARTING_NOTICE } from "../site-admin.js";
import { buildSitesRegistrations } from "../tool-registrations.js";
import { bundledAgentPluginsDir } from "#src/server/runtime/composition/site-paths";

/**
 * @file `sites_create_site` / `sites_switch_site` — the chat half of the admin Sites screen's
 * Create / Activate, through the same `site-admin.ts` functions. Fake `SitesToolDeps` only. Every
 * refusal also asserts the side-effecting fake never ran.
 */

const PRINCIPAL_ID = "principal-under-test";
const SITE: SiteListEntry = { name: "alpha", dir: "/repo/sites/alpha", displayName: "Alpha", createdAt: "2026-10-05T00:00:00.000Z", active: false };

function ctxFor(input: unknown): ToolExecutionContext {
  return {
    executionId: "exec-sites",
    principal: { id: PRINCIPAL_ID } as ToolExecutionContext["principal"],
    run: { id: "run-1" } as ToolExecutionContext["run"],
    input,
    signal: new AbortController().signal,
  };
}

interface Fake {
  deps: SitesToolDeps;
  creates: unknown[];
  persists: unknown[];
  authorizeCalls: number;
}

function fake(options: { allow?: boolean; switcherEnabled?: boolean; switcherCompatible?: boolean } = {}): Fake {
  const state: Fake = { creates: [], persists: [], authorizeCalls: 0, deps: undefined as never };
  state.deps = {
    bundledSourceRoot: bundledAgentPluginsDir(),
    workspaceId: "ws-sites",
    authorize: async () => (state.authorizeCalls++, { allowed: options.allow ?? true, reason: options.allow === false ? "denied" : "matched" }),
    isSiteSwitcherEnabled: () => options.switcherEnabled ?? true,
    listSites: () => [SITE],
    readSiteRunning: () => null,
    createSite: async (required, optional) => (state.creates.push([required, optional]), { name: required.name, dir: `/repo/sites/${required.name}`, siteId: "new-id" } as never),
    persistActiveSite: (required, optional) => void state.persists.push([required, optional]),
    siteBinding: options.switcherCompatible === false
      ? { dir: "/some/site", name: "some-site", dirOverridden: true, switcherCompatible: false }
      : { dir: "/repo/sites/served", name: "served", dirOverridden: false, switcherCompatible: true },
  };
  return state;
}

function handlerFor(deps: SitesToolDeps, id: string, answers: (Record<string, unknown> | null)[] = [{ decision: "confirm" }]): ToolRegistration["handler"] {
  let count = 0;
  const surfaceExchanges = createSurfaceExchangeStore({
    clock: createSystemClock(), scheduler: createTimeoutScheduler({}), defaultChannel: "mcp-ui",
    idGenerator: { newId: () => `exchange-${++count}` },
  });
  const found = buildSitesRegistrations(deps, { surfaces: { surfaceExchanges } }).find(({ descriptor }) => descriptor.id === id);
  assert.ok(found, `expected a registration for '${id}'`);
  return (ctx, options: ToolExecutionOptions = {}) => found.handler(ctx, answers.length === 0 ? options : {
    ...options,
    emitSurface: async emission => {
      await options.emitSurface?.(emission);
      const params = answers[count - 1];
      assert.ok(params, "expected a fixture answer for each card");
      assert.deepEqual(surfaceExchanges.deliver({ exchangeId: `exchange-${count}`, principalId: PRINCIPAL_ID, params }, { toolId: id }), { ok: true });
    },
  });
}

test("sites_create_site: creates under the served tree and returns the new site", async () => {
  const env = fake();
  const result = await handlerFor(env.deps, "sites_create_site")(ctxFor({ name: "beta" }));
  assert.deepEqual(env.creates, [[{ name: "beta", adminPassword: "tovu-dev" }, { cwd: "/repo" }]]);
  assert.deepEqual(result, { name: "beta", dir: "/repo/sites/beta", siteId: "new-id" });
});

test("sites_create_site: a name outside the folder pattern is refused before anything runs", async () => {
  const env = fake();
  await assert.rejects(() => handlerFor(env.deps, "sites_create_site")(ctxFor({ name: "../x" })), (err: unknown) => err instanceof Error && err.name === "SitesInputError");
  assert.equal(env.authorizeCalls, 0);
  assert.equal(env.creates.length, 0);
});

test("sites_create_site: flag off refuses SITE_SWITCHING_DISABLED before authorize", async () => {
  const env = fake({ switcherEnabled: false });
  await assert.rejects(
    () => handlerFor(env.deps, "sites_create_site")(ctxFor({ name: "beta" })),
    (err: unknown) => err instanceof Error && (err as { code?: string }).code === "SITE_SWITCHING_DISABLED" && err.message === "site switching is disabled on this deployment",
  );
  assert.equal(env.authorizeCalls, 0);
  assert.equal(env.creates.length, 0);
});

test("sites_create_site: an occupied name comes back with the schema attached (a retry with another name fixes it)", async () => {
  const env = fake();
  env.deps.createSite = async () => {
    const { InitDirNotEmptyError } = await import("#src/platform/site-dir/index");
    throw new InitDirNotEmptyError({ message: "sites/beta already exists" });
  };
  await assert.rejects(
    () => handlerFor(env.deps, "sites_create_site")(ctxFor({ name: "beta" })),
    (err: unknown) => err instanceof Error && err.name === "ToolInputError" && err.message.includes("sites/beta already exists"),
  );
});

test("sites_create_site: a caller without system.write is refused and nothing is created", async () => {
  const env = fake({ allow: false });
  await assert.rejects(() => handlerFor(env.deps, "sites_create_site")(ctxFor({ name: "beta" })), (err: unknown) => err instanceof ForbiddenError);
  assert.equal(env.creates.length, 0);
});

test("sites_switch_site: with no dev supervisor it persists the choice and returns the restart instructions", async () => {
  const env = fake();
  const result = await handlerFor(env.deps, "sites_switch_site")(ctxFor({ name: "alpha" }));
  assert.deepEqual(env.persists, [[{ name: "alpha" }, { cwd: "/repo" }]]);
  assert.deepEqual(result, { activeSiteName: "alpha", restartRequired: true, restartInstructions: SITE_SWITCH_RESTART_INSTRUCTIONS, restarting: false });
});

test("sites_switch_site: under npm run dev it restarts by default; restartNow:false only saves", async () => {
  const env = fake();
  const requests: unknown[] = [];
  env.deps.devRestart = { requestRestart: (required) => void requests.push(required) };
  const result = await handlerFor(env.deps, "sites_switch_site")(ctxFor({ name: "alpha" }));
  assert.deepEqual(result, { activeSiteName: "alpha", restartRequired: true, restartInstructions: SITE_SWITCH_RESTARTING_NOTICE, restarting: true });
  assert.deepEqual(requests, [{ reason: "switch site to 'alpha'" }]);

  const saved = await handlerFor(env.deps, "sites_switch_site")(ctxFor({ name: "alpha", restartNow: false }));
  assert.deepEqual(saved, { activeSiteName: "alpha", restartRequired: true, restartInstructions: SITE_SWITCH_RESTART_INSTRUCTIONS });
  assert.equal(requests.length, 1);
});

test("sites_switch_site: an unknown site is a schema-attached refusal and nothing is persisted", async () => {
  const env = fake();
  await assert.rejects(
    () => handlerFor(env.deps, "sites_switch_site")(ctxFor({ name: "ghost" })),
    (err: unknown) => err instanceof Error && err.name === "ToolInputError" && err.message.includes("site 'ghost' was not found"),
  );
  assert.equal(env.persists.length, 0);
});

test("sites_switch_site uses the actual boot binding to acknowledge the current site without restart", async () => {
  const env = fake();
  env.deps.listSites = () => [{ ...SITE, name: "served", dir: "/repo/sites/served" }];
  env.deps.readSiteRunning = () => assert.fail("own lease must not be treated as another process");
  env.deps.devRestart = { requestRestart: () => assert.fail("must not restart the current site") };
  assert.deepEqual(await handlerFor(env.deps, "sites_switch_site")(ctxFor({ name: "served" })), {
    activeSiteName: "served", restartRequired: false, restartInstructions: "This site is already active.", restarting: false,
  });
  assert.deepEqual(env.persists, [[{ name: "served" }, { cwd: "/repo" }]]);
});

test("sites_switch_site: an install-dir boot refuses SITE_BINDING_NOT_SWITCHABLE before authorize", async () => {
  const env = fake({ switcherCompatible: false });
  await assert.rejects(
    () => handlerFor(env.deps, "sites_switch_site")(ctxFor({ name: "alpha" })),
    (err: unknown) => err instanceof Error && (err as { code?: string }).code === "SITE_BINDING_NOT_SWITCHABLE",
  );
  assert.equal(env.authorizeCalls, 0);
  assert.equal(env.persists.length, 0);
});

test("sites_switch_site: an occupied Desktop target returns its URL without saving or restarting", async () => {
  const env = fake();
  env.deps.readSiteRunning = ({ dir }) => {
    assert.equal(dir, SITE.dir);
    return { pid: 42, port: 53775, app: "Desktop", scheme: "https", started: "2026-10-26T00:00:00Z", token: ["test", "lease"].join("-") };
  };
  env.deps.devRestart = { requestRestart: () => assert.fail("occupied target must not restart") };
  await assert.rejects(() => handlerFor(env.deps, "sites_switch_site")(ctxFor({ name: "alpha" })), {
    message: "That site is open in the Desktop app at https://localhost:53775/admin/ — close it there first or open it there",
    code: "SITE_ALREADY_RUNNING",
  });
  assert.deepEqual(env.persists, []);
});

test("sites_create_site never calls the create port for a cancelled request", async () => {
  const env = fake();
  const abort = new Error("caller cancelled site creation");
  const context = { ...ctxFor({ name: "beta" }), signal: AbortSignal.abort(abort) };
  await assert.rejects(handlerFor(env.deps, "sites_create_site")(context), error => error === abort);
  assert.deepEqual(env.creates, []);
  assert.deepEqual(env.persists, []);
});

test("both site writes require a human response and leave state untouched when declined", async () => {
  for (const id of ["sites_create_site", "sites_switch_site"]) {
    const env = fake();
    const context = ctxFor({ name: "alpha" });
    await assert.rejects(handlerFor(env.deps, id, [])(context), /SITES_NO_CONFIRMATION_CHANNEL/);
    let sawCard = false;
    const result = await handlerFor(env.deps, id, [{ decision: "cancel" }])(context, {
      emitSurface: async () => {
        sawCard = true;
        assert.deepEqual(env.creates, []);
        assert.deepEqual(env.persists, []);
      },
    });
    assert.equal(sawCard, true);
    assert.equal((result as Record<string, unknown>)[id === "sites_create_site" ? "created" : "switched"], false);
    assert.deepEqual(env.creates, []);
    assert.deepEqual(env.persists, []);
  }
});

test("site activation checks system.write and rechecks it after confirmation", async () => {
  const denied = fake({ allow: false });
  await assert.rejects(handlerFor(denied.deps, "sites_switch_site")(ctxFor({ name: "alpha" })), ForbiddenError);
  assert.deepEqual(denied.persists, []);

  const revoked = fake();
  await assert.rejects(handlerFor(revoked.deps, "sites_switch_site")(ctxFor({ name: "alpha" }), {
    emitSurface: async () => { revoked.deps.authorize = async () => ({ allowed: false, reason: "revoked" }); },
  }), ForbiddenError);
  assert.deepEqual(revoked.persists, []);
});

const NOTION = { pluginId: "notion", displayName: "Notion", helpUrl: "https://example.org/tokens" };

test("sites_create_site lists bundled token sign-in plugins with system.read and without a card", async () => {
  const env = fake({ switcherEnabled: false });
  env.deps.listTokenSignInPlugins = async () => [NOTION];
  env.deps.authorize = async ({ permission, entityType, workspaceId }) => {
    assert.equal(entityType, "site-registry");
    assert.equal(workspaceId, "ws-sites");
    return { allowed: permission === "system.read", reason: "observer" };
  };
  const context = ctxFor({ listTokenSignInPlugins: true });
  assert.deepEqual(await handlerFor(env.deps, "sites_create_site", [])(context), { plugins: [NOTION] });
  env.deps.authorize = async () => ({ allowed: false, reason: "denied" });
  env.deps.listTokenSignInPlugins = async () => assert.fail("denied read reached the plugin catalog");
  await assert.rejects(handlerFor(env.deps, "sites_create_site", [])(context), ForbiddenError);
  assert.deepEqual(env.creates, []);
});

test("site creation accepts passwords and tokens only from the private form", async () => {
  const env = fake();
  const password = "test-selected-password";
  const token = "test-plugin-access-token";
  env.deps.listTokenSignInPlugins = async () => [NOTION];
  env.deps.siteCreationPorts = {
    ...env.deps, customCredentialsHttpClient: {} as never,
    credentials: composePluginCredentials({ httpClient: {} as never }),
    checkAgentPluginAccessToken: async (_deps, input) => {
      assert.deepEqual(input, { pluginId: "notion", token });
      return "ok";
    },
    sealPendingAgentPluginTokens: async ({ tokens }) => assert.deepEqual(tokens, { notion: token }),
  };
  const cards: unknown[] = [];
  const invoke = handlerFor(env.deps, "sites_create_site", [
    { decision: "confirm" }, { adminPassword: password, "plugin.notion": token },
  ]);
  const result = await invoke(ctxFor({ name: "beta", configureCredentials: true }), {
    emitSurface: async emission => { cards.push(emission); assert.deepEqual(env.creates, []); },
  });
  assert.equal(cards.length, 2);
  assert.deepEqual(result, {
    name: "beta", dir: "/repo/sites/beta", siteId: "new-id", agentPluginTokens: { status: "saved", pluginIds: ["notion"] },
  });
  assert.deepEqual(env.creates, [[{ name: "beta", adminPassword: password }, { cwd: "/repo" }]]);
  assert.ok(!JSON.stringify({ cards, result }).includes(password));
  assert.ok(!JSON.stringify({ cards, result }).includes(token));

  await assert.rejects(handlerFor(env.deps, "sites_create_site", [])(ctxFor({ name: "beta", adminPassword: password })), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /secure form/);
    assert.ok(!error.message.includes(password));
    return true;
  });
  assert.equal(env.creates.length, 1);
});

test("credential form failures cannot leak a password from the create port", async () => {
  const env = fake();
  const password = "test-password-in-upstream-error";
  env.deps.listTokenSignInPlugins = async () => [];
  env.deps.createSite = async () => { throw new Error(`upstream exception contained ${password}`); };
  const invoke = handlerFor(env.deps, "sites_create_site", [{ decision: "confirm" }, { adminPassword: password }]);
  const result = await invoke(ctxFor({ name: "beta", configureCredentials: true }));
  assert.deepEqual(result, { created: false, status: "failed", message: "Could not create the site with the submitted credentials." });
  assert.ok(!JSON.stringify(result).includes(password));
});
