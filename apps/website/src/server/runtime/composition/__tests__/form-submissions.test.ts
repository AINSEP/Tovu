import { receiverKeyLabel } from "@jini-ai/cms/forms/destinations/key-store";
import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import type { FormDefinitionRecord, FormSubmissionRecord } from "@jini-ai/cms/forms";
import { InMemoryEventBus, InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { createFakeClock } from "#src/__tests__/support/fake-clock";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { createCustomCredential, InMemoryCustomCredentialSetRepo, listCustomCredentials, resolveCustomCredentialByLabel, type CustomCredentialWriteDeps } from "#src/features/custom-credentials/index";
import type { PluginDeployHostKit as DeployHostKit } from "@jini-ai/devops/deploy";
import { FORM_DESTINATION_KEY_LABEL_PREFIX } from "#src/features/form-destinations/key-store";
import type { FormDestinationPage, FormDestinationRegistry, FormDestinationKit } from "@jini-ai/cms/forms";
import { InMemorySettingsRepo, ensureSettingDefinitions, SCOPE_BIT, set } from "@jini-ai/core/settings";
import { ensureFormDestinationSetting } from "@jini-ai/cms/settings/site/form-destination";
import { FORM_PULL_LEASE_MS } from "@jini-ai/cms/forms/destinations/pull";
import { closeSqliteConnection, sqliteKernel } from "#src/platform/db/kernel/drivers/sqlite";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { SqlFormPullLeaseRepo } from "@jini-ai/cms/forms/sql";
import { schemaErasedKernel } from "#src/platform/db/content-kernel";
import { composeFormSubmissions, type FormSubmissionsCompositionDeps } from "../form-submissions.js";

/** @file The composed form destination pull: saved keys → destination pages → import → acknowledge → outbox. */

const W = "ws-1";
const waitlist: FormDefinitionRecord = { id: "f1", workspaceId: W, slug: "waitlist", name: "Waitlist", status: "active", notify: { enabled: true, recipients: [] },
  createdAt: "t", updatedAt: "t", version: 1, fields: [{ id: "email", label: "Email", type: "email", required: true, maxLength: 254 }] };
const page = (ids: string[], slug = "waitlist"): FormDestinationPage => ({ hasMore: false, nextAfter: ids.length,
  items: ids.map((id, index) => ({ seq: index + 1, id, formSlug: slug, answers: { email: `${id}@example.com` }, submittedAt: "2026-10-19T10:00:00.000Z", ip: null })) });

// The real lease store over an in-memory content.db, so the pins below exercise the shipped claim rules.
const openStores: Parameters<typeof closeSqliteConnection>[0][] = [];
after(() => { for (const store of openStores) closeSqliteConnection(store); });
function realLeases(): SqlFormPullLeaseRepo {
  const db = openContentDb({ filePath: ":memory:" });
  openStores.push({ source: db });
  return new SqlFormPullLeaseRepo({ kernel: schemaErasedKernel({ store: sqliteKernel({ source: db }) }), table: "form_receiver_pulls" });
}

function setup({ hosts }: { hosts: Record<string, { pages?: FormDestinationPage[]; fail?: string; pull?: () => Promise<FormDestinationPage> }> }) {
  const keyring = new InMemoryKeyring();
  let n = 0;
  const clock = createFakeClock({ startIso: "2026-10-19T12:00:00.000Z" });
  const credentials: CustomCredentialWriteDeps = { repo: new InMemoryCustomCredentialSetRepo(), sealer: new AesGcmSecretSealer({ keyring }), keyring, clock, idGen: { newId: () => `cred-${++n}` } };
  const rows: FormSubmissionRecord[] = [];
  const acks: Record<string, string[]> = {};
  const outboxReads: string[] = [];
  const inner = new InMemoryOutbox();
  // Counts every outbox call except `enqueue`, i.e. the background delivery pass.
  const outbox = new Proxy(inner, { get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver);
    if (typeof value !== "function") return value;
    return (...args: unknown[]) => { if (prop !== "enqueue") outboxReads.push(String(prop)); return value.apply(target, args); };
  } });
  // Each saved scope resolves to its own fake destination, as a co-hosted one resolves by host id.
  const pulls: string[] = [];
  const modules = new Map(Object.entries(hosts).map(([scope, host]) => [scope, { module: {
    pull: async () => {
      pulls.push(scope);
      if (host.pull) return host.pull();
      if (host.fail) throw new Error(host.fail);
      return host.pages?.shift() ?? { items: [], nextAfter: 0, hasMore: false };
    },
    ack: async ({ ids }: { ids: readonly string[] }) => { (acks[scope] ??= []).push(...ids); return { acknowledged: ids.length }; },
  } }]));
  let registryLoads = 0;
  const deps: FormSubmissionsCompositionDeps = {
    formDefinitionRepo: { list: async () => [waitlist], findBySlug: async ({ slug }) => (slug === "waitlist" ? waitlist : null) },
    formSubmissionRepo: { create: async (record) => { rows.push(record); }, transaction: async (work) => work() },
    receipts: { claim: async () => true },
    pullLeases: realLeases(),
    outbox, bus: new InMemoryEventBus(), clock: { ...clock, nowIso: () => new Date(clock.nowMs()).toISOString() },
    idGen: { newId: () => `id-${++n}` }, credentials,
    loadFormDestinations: async () => { registryLoads += 1; return { resolve: ({ scope }: { scope: string }) => modules.get(scope), get: () => undefined, list: () => [], refusals: [] } as unknown as FormDestinationRegistry; },
    settingsRepo: new InMemorySettingsRepo(),
  };
  const save = async (scope: string, url: string) => createCustomCredential(credentials, { workspaceId: W, label: receiverKeyLabel({ labelPrefix: FORM_DESTINATION_KEY_LABEL_PREFIX, scope }), category: "hosting", baseUrl: url, connection: { token: "k".repeat(43) } });
  return { deps, rows, acks, outboxReads, pulls, clock, save, registryLoads: () => registryLoads };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("no saved destination: a next-step message, and no host or registry is touched", async () => {
  const s = setup({ hosts: {} });
  const result = await composeFormSubmissions(s.deps, { kit: {} as DeployHostKit }).pull.pull({ workspaceId: W });
  assert.deepEqual(result.destinations, []);
  assert.match(result.message, /No published site receives form submissions yet\. Publish the site/);
  assert.equal(s.registryLoads(), 0);
});

test("one host imports and is acknowledged; a failing host is reported and does not stop the other", async () => {
  const s = setup({ hosts: { "host-ok": { pages: [page(["r1", "r2"])] }, "host-bad": { fail: `host said no to ${"k".repeat(43)}` } } });
  await s.save("host-ok", "https://ok.example");
  await s.save("host-bad", "https://bad.example");
  const logged: string[] = [];
  const result = await composeFormSubmissions(s.deps, { kit: {} as DeployHostKit, logError: (line) => logged.push(line) }).pull.pull({ workspaceId: W });
  await settle();
  assert.equal(s.rows.length, 2);
  assert.deepEqual(s.acks, { "host-ok": ["r1", "r2"] });
  const ok = result.destinations.find((report) => report.targetId === "host-ok");
  const bad = result.destinations.find((report) => report.targetId === "host-bad");
  assert.deepEqual({ imported: ok?.imported, acknowledged: ok?.acknowledged, url: ok?.url, error: ok?.error }, { imported: 2, acknowledged: 2, url: "https://ok.example", error: undefined });
  assert.equal(bad?.imported, 0);
  assert.match(bad?.error ?? "", /host said no/);
  // The person gets the next step and a reference; the log has the full cause under it, never the key.
  const reference = /report reference (\S+): the site's server log has the details\.$/.exec(bad?.error ?? "")?.[1];
  assert.ok(reference, "the report names a reference");
  assert.equal(logged.length, 1);
  assert.match(logged[0]!, new RegExp(`^\\[form-submissions\\] pull from https://bad\\.example \\(host-bad\\) failed, reference ${reference}: Error: host said no to \\[redacted\\]\\n\\s+at `));
  assert.ok(!logged[0]!.includes("k".repeat(43)) && !(bad?.error ?? "").includes("k".repeat(43)), "the key is never logged or returned");
  assert.match(result.message, /^Imported 2 new form submissions from 2 published sites\./);
  assert.match(result.message, /https:\/\/bad\.example: .*host said no/);
  assert.ok(s.outboxReads.length > 0, "notification delivery starts once something was imported");
});

test("a target filter pulls only that destination; nothing imported means no delivery pass", async () => {
  const s = setup({ hosts: { "host-a": { pages: [] }, "host-b": { pages: [page(["x"])] } } });
  await s.save("host-a", "https://a.example");
  await s.save("host-b", "https://b.example");
  const result = await composeFormSubmissions(s.deps, { kit: {} as DeployHostKit }).pull.pull({ workspaceId: W }, { targetId: "host-a" });
  await settle();
  assert.deepEqual(result.destinations.map((report) => report.targetId), ["host-a"]);
  assert.equal(result.message, "Imported 0 new form submissions from 1 published site.");
  assert.deepEqual(s.outboxReads, []);
  assert.deepEqual(s.acks, {});
});

test("the message names invalid, skipped and still-waiting rows", async () => {
  const unknown = page(["u1"], "gone");
  const invalid: FormDestinationPage = { hasMore: true, nextAfter: 1, items: [{ seq: 1, id: "i1", formSlug: "waitlist", answers: { email: "not-an-email" }, submittedAt: "x", ip: null }] };
  const s = setup({ hosts: { h: { pages: [invalid, unknown] } } });
  await s.save("h", "https://h.example");
  const result = await composeFormSubmissions(s.deps, { kit: {} as DeployHostKit }).pull.pull({ workspaceId: W });
  await settle();
  assert.match(result.message, /^Imported 1 new form submission from 1 published site\./);
  assert.match(result.message, /1 did not pass the form's checks/);
  assert.match(result.message, /1 belong to forms that no longer exist/);
  assert.equal(result.destinations[0]?.skipped.length, 1);
});

test("the publish-side port hands the site's active forms, as the generic manifest, to the receiver auto selects", async () => {
  const s = setup({ hosts: {} });
  const cohosted = { descriptor: { id: "dest", label: "Dest", module: "d.mjs", receive: "co-hosted" as const, hosts: ["host-a"] }, pluginId: "p", module: {} };
  s.deps = { ...s.deps, loadFormDestinations: async () => ({ list: () => [cohosted], get: () => cohosted, resolve: () => cohosted, refusals: [] }) };
  const preview = await composeFormSubmissions(s.deps).destination.previewInput({ workspaceId: W, hostingTargetId: "host-a", projectName: "demo", kit: {} as DeployHostKit });
  assert.deepEqual(preview.hosting?.forms.map((form) => form.slug), ["waitlist"]);
});

test("external receiver preview opens the current site's saved credential and forwards its connection fields", async () => {
  const s = setup({ hosts: {} });
  const repo = new InMemorySettingsRepo();
  const settings = { repo, clock: s.deps.clock, ids: s.deps.idGen, principals: { findActiveById: async () => null },
    authorize: async () => ({ allowed: true, reason: "test" }) };
  await ensureFormDestinationSetting({ deps: { ...settings, settingsRepo: repo, ensureSettingDefinitions }, systemPrincipalId: "system" });
  await set({ deps: settings, input: { namespace: "core.forms", key: "receiver", scope: "workspace",
    workspaceId: W, value: "external-inbox", callerPrincipalId: "owner" } });
  const kit: FormDestinationKit = { timeouts: {}, fetch: async () => assert.fail("preview is read-only") };
  const calls: unknown[] = [];
  const entry: NonNullable<ReturnType<FormDestinationRegistry["get"]>> = {
    descriptor: { id: "external-inbox", label: "External inbox", module: "receiver.mjs", receive: "external", credentialLabel: "Inbox key" },
    pluginId: "external",
    module: { preview: async input => {
      calls.push({ kit: input.kit, slugs: input.forms.map(form => form.slug), site: input.site, credential: input.credential });
      return { status: "on", forms: 1, message: "The waitlist goes to the external inbox.", changes: [] };
    } },
  };
  const destination = composeFormSubmissions({ ...s.deps, settingsRepo: repo, loadFormDestinations: async ({ workspaceId }) => {
    assert.equal(workspaceId, W);
    return { list: () => [entry], get: id => id === entry.descriptor.id ? entry : undefined, resolve: () => undefined, refusals: [] };
  } }).destination;
  const preview = () => destination.previewInput({ workspaceId: W, hostingTargetId: "hosting-a", projectName: "spring-launch", kit });

  await createCustomCredential(s.deps.credentials, { workspaceId: "other-site", label: "Inbox key", category: "hosting",
    baseUrl: "https://foreign.example", connection: { token: "foreign-token" } });
  assert.deepEqual(await preview(), { formSubmissions: { status: "off", forms: 1, changes: [],
    message: 'Form submissions: form destination \'external-inbox\' needs its saved connection "Inbox key". Save it under Custom credentials with exactly that label, then try again.' } });
  assert.deepEqual(calls, []);
  await createCustomCredential(s.deps.credentials, { workspaceId: W, label: "Inbox key", category: "hosting",
    baseUrl: "https://inbox.example", connection: { username: "form-publisher", token: "inbox-fixture-token" } });
  assert.deepEqual(await preview(), { formSubmissions: { status: "on", forms: 1, message: "The waitlist goes to the external inbox.", changes: [] } });
  assert.deepEqual(calls, [{ kit, slugs: ["waitlist"], site: { projectName: "spring-launch" },
    credential: { baseUrl: "https://inbox.example", username: "form-publisher", token: "inbox-fixture-token" } }]);
});

// ---- Security pins (phase A): the per-receiver pull lease and the automatic pull's admission. ----

/** A receiver whose first page waits until the test releases it, to hold a pull in flight. */
function heldHost() {
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const inFlight = new Promise<void>((resolve) => { entered = resolve; });
  return { release, inFlight, host: { pull: async (): Promise<FormDestinationPage> => { entered(); await released; return page(["held-1"]); } } };
}

test("security: a manual pull while the receiver's pull is in flight answers already-running and reads nothing", async () => {
  const held = heldHost();
  const s = setup({ hosts: { h: held.host } });
  await s.save("h", "https://h.example");
  const port = composeFormSubmissions(s.deps, { kit: {} as DeployHostKit }).pull;
  const first = port.pull({ workspaceId: W });
  await held.inFlight;
  const second = await port.pull({ workspaceId: W });
  assert.deepEqual({ ran: second.ran, reason: second.ran ? undefined : second.reason, refused: second.destinations[0]?.refused }, { ran: false, reason: "already-running", refused: "already-running" });
  assert.match(second.message, /https:\/\/h\.example: a pull from this site is already running/);
  assert.deepEqual(s.pulls, ["h"], "the refused pull never reached the receiver");
  held.release();
  const done = await first;
  assert.equal(done.ran, true);
  assert.equal(done.totals.imported, 1);
});

test("security: the automatic pull is skipped within a minute of the last start, while a manual pull still runs", async () => {
  const s = setup({ hosts: { h: { pages: [] } } });
  await s.save("h", "https://h.example");
  const composed = composeFormSubmissions(s.deps, { kit: {} as DeployHostKit });
  await composed.pull.pull({ workspaceId: W });
  s.clock.advanceMs(59_000);
  await composed.autoPull.run({ workspaceId: W });
  assert.deepEqual(s.pulls, ["h"], "an automatic pull 59 s after the last start reads nothing");
  await composed.pull.pull({ workspaceId: W });
  assert.deepEqual(s.pulls, ["h", "h"], "a manual pull bypasses the recent-start check");
  s.clock.advanceMs(60_000);
  await composed.autoPull.run({ workspaceId: W });
  assert.deepEqual(s.pulls, ["h", "h", "h"]);
});

test("security: a lease left by a crashed pull blocks the receiver only until it expires", async () => {
  const s = setup({ hosts: { h: { pages: [] } } });
  await s.save("h", "https://h.example");
  // A pull that claimed the lease and then died without releasing it.
  const crashed = await s.deps.pullLeases.claim({ workspaceId: W, receiverKey: "h:https://h.example", token: "crashed",
    nowIso: s.deps.clock.nowIso(), recentMs: 0, leaseMs: FORM_PULL_LEASE_MS });
  assert.deepEqual(crashed, { claimed: true });
  const port = composeFormSubmissions(s.deps, { kit: {} as DeployHostKit }).pull;
  s.clock.advanceMs(FORM_PULL_LEASE_MS - 1);
  assert.equal((await port.pull({ workspaceId: W })).ran, false);
  s.clock.advanceMs(1);
  assert.equal((await port.pull({ workspaceId: W })).ran, true);
  assert.deepEqual(s.pulls, ["h"]);
});

test("security: core.forms/autoPull false stops the automatic pull, never the manual one", async () => {
  const s = setup({ hosts: { h: { pages: [] } } });
  await s.save("h", "https://h.example");
  // Registered with default OFF here; lot F4 owns the real definition (default ON).
  await ensureSettingDefinitions({ settingsRepo: s.deps.settingsRepo, clock: s.deps.clock, ids: s.deps.idGen, principals: { findActiveById: async ({ id }) => ({ id }) } },
    { namespace: "core.forms", systemPrincipalId: "system", definitions: [{ key: "autoPull", schema: { type: "boolean" }, defaultValue: false, scopes: SCOPE_BIT.workspace }] });
  const composed = composeFormSubmissions(s.deps, { kit: {} as DeployHostKit });
  await composed.autoPull.run({ workspaceId: W });
  assert.deepEqual(s.pulls, []);
  await composed.pull.pull({ workspaceId: W });
  assert.deepEqual(s.pulls, ["h"]);
});

test("the pull reports per-form counts and totals beside the existing per-receiver report", async () => {
  const s = setup({ hosts: { h: { pages: [{ hasMore: false, nextAfter: 3, items: [...page(["a1", "a2"]).items, ...page(["g1"], "gone").items] }] } } });
  await s.save("h", "https://h.example");
  const result = await composeFormSubmissions(s.deps, { kit: {} as DeployHostKit }).pull.pull({ workspaceId: W });
  assert.deepEqual(result.forms, [
    { formId: "f1", formSlug: "waitlist", imported: 2, alreadyImported: 0, unmapped: 0, failed: 0 },
    { formId: null, formSlug: "gone", imported: 0, alreadyImported: 0, unmapped: 1, failed: 0 },
  ]);
  assert.deepEqual(result.totals, { imported: 2, alreadyImported: 0, unmapped: 1, failed: 0 });
  assert.equal(result.ran, true);
  assert.equal(result.destinations[0]?.imported, 2);
});

test("rows of a page whose import fails count as failed for their form; earlier pages keep their counts", async () => {
  const s = setup({ hosts: { h: { pages: [{ ...page(["ok-1"]), hasMore: true }, { ...page(["bad-1", "bad-2"]), hasMore: false }] } } });
  await s.save("h", "https://h.example");
  let claims = 0;
  s.deps = { ...s.deps, receipts: { claim: async () => { claims += 1; if (claims === 2) throw new Error("store offline"); return true; } } };
  const result = await composeFormSubmissions(s.deps, { kit: {} as DeployHostKit, logError: () => {} }).pull.pull({ workspaceId: W });
  assert.deepEqual(result.forms, [{ formId: "f1", formSlug: "waitlist", imported: 1, alreadyImported: 0, unmapped: 0, failed: 2 }]);
  assert.deepEqual(result.totals, { imported: 1, alreadyImported: 0, unmapped: 0, failed: 2 });
  assert.match(result.destinations[0]?.error ?? "", /store offline/);
});

test("a receiver whose import fails mid-pull reports the pages it committed, as its per-form counts do", async () => {
  const s = setup({ hosts: { h: { pages: [{ ...page(["ok-1"]), hasMore: true }, { ...page(["bad-1"]), hasMore: false }] } } });
  await s.save("h", "https://h.example");
  let claims = 0;
  s.deps = { ...s.deps, receipts: { claim: async () => { claims += 1; if (claims === 2) throw new Error("store offline"); return true; } } };
  const result = await composeFormSubmissions(s.deps, { kit: {} as DeployHostKit, logError: () => {} }).pull.pull({ workspaceId: W });
  assert.deepEqual([result.destinations[0]?.imported, result.totals.imported], [1, 1]);
  assert.match(result.message, /^Imported 1 new form submission from 1 published site\./);
});

test("drained resolves only once the notification drain a pull started has settled", async () => {
  const s = setup({ hosts: { h: { pages: [page(["r1"])] } } });
  await s.save("h", "https://h.example");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let notified = 0;
  await s.deps.bus.subscribe({ eventName: "form.submission.received", handler: async () => { await gate; notified += 1; } });
  const composed = composeFormSubmissions(s.deps, { kit: {} as DeployHostKit });
  await composed.pull.pull({ workspaceId: W });
  let drained = false;
  const waiting = composed.autoPull.drained().then(() => { drained = true; });
  await settle();
  assert.equal(drained, false, "the drain is still delivering");
  release();
  await waiting;
  assert.equal(notified, 1);
});

const DRAIN_FAILED_LINE = "[form-submissions] notification delivery for pulled submissions failed; the outbox retries it";

/** An outbox whose enqueue works (the import commits) and whose background drain's claim fails. */
function claimFailingOutbox(): InMemoryOutbox {
  return new Proxy(new InMemoryOutbox(), { get(target, prop, receiver) {
    if (prop === "claimPending") return async () => { throw new Error("outbox offline"); };
    const value = Reflect.get(target, prop, receiver);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

test("a notification drain that fails logs one line, and drained still resolves", async () => {
  const s = setup({ hosts: { h: { pages: [page(["r1"])] } } });
  await s.save("h", "https://h.example");
  s.deps = { ...s.deps, outbox: claimFailingOutbox() };
  const warned: string[] = [];
  const composed = composeFormSubmissions(s.deps, { kit: {} as DeployHostKit, warn: (line) => warned.push(line) });

  const result = await composed.pull.pull({ workspaceId: W });
  await composed.autoPull.drained();

  assert.equal(result.totals.imported, 1);
  assert.deepEqual(warned, [DRAIN_FAILED_LINE]);
});

test("with no warn given, a failed notification drain logs to console.warn", async (t) => {
  const s = setup({ hosts: { h: { pages: [page(["r1"])] } } });
  await s.save("h", "https://h.example");
  s.deps = { ...s.deps, outbox: claimFailingOutbox() };
  const warned: string[] = [];
  t.mock.method(console, "warn", (line: string) => { warned.push(line); });
  const composed = composeFormSubmissions(s.deps, { kit: {} as DeployHostKit });

  await composed.pull.pull({ workspaceId: W });
  await composed.autoPull.drained();

  assert.deepEqual(warned, [DRAIN_FAILED_LINE]);
});

test("a receiver that says more rows are waiting tells the person to pull again", async () => {
  const s = setup({ hosts: { h: { pages: [{ items: [], nextAfter: 0, hasMore: true }] } } });
  await s.save("h", "https://h.example");

  const result = await composeFormSubmissions(s.deps, { kit: {} as DeployHostKit }).pull.pull({ workspaceId: W });

  assert.equal(result.destinations[0]?.hasMore, true);
  assert.equal(result.message, "Imported 0 new form submissions from 1 published site. More are waiting: pull again.");
});

test("a saved receiver whose destination is no longer installed is reported as failed, not thrown", async () => {
  const s = setup({ hosts: {} });
  await s.save("orphan", "https://orphan.example");

  const result = await composeFormSubmissions(s.deps, { kit: {} as DeployHostKit, logError: () => {} }).pull.pull({ workspaceId: W });

  assert.equal(result.ran, true);
  assert.match(result.destinations[0]?.error ?? "", /^no installed form destination returns submissions for orphan\. Turn on the plugin that provides it/);
});

test("one form's rows from two receivers are counted as one form row", async () => {
  const s = setup({ hosts: { "host-a": { pages: [page(["a1", "a2"])] }, "host-b": { pages: [page(["b1"])] } } });
  await s.save("host-a", "https://a.example");
  await s.save("host-b", "https://b.example");

  const result = await composeFormSubmissions(s.deps, { kit: {} as DeployHostKit }).pull.pull({ workspaceId: W });
  await settle();

  assert.deepEqual(result.forms, [{ formId: "f1", formSlug: "waitlist", imported: 3, alreadyImported: 0, unmapped: 0, failed: 0 }]);
  assert.deepEqual(result.totals, { imported: 3, alreadyImported: 0, unmapped: 0, failed: 0 });
});

test("a pull that counted no rows reads no form definitions for ids", async () => {
  const s = setup({ hosts: { h: { pages: [] } } });
  await s.save("h", "https://h.example");
  let lists = 0;
  s.deps = { ...s.deps, formDefinitionRepo: { ...s.deps.formDefinitionRepo, list: async () => { lists += 1; return [waitlist]; } } };

  const result = await composeFormSubmissions(s.deps, { kit: {} as DeployHostKit }).pull.pull({ workspaceId: W });

  assert.deepEqual([result.ran, result.forms, lists], [true, [], 0]);
});

test("previously receipted rows are counted and acknowledged without another submission or notification", async () => {
  const s = setup({ hosts: { h: { pages: [page(["old-1", "old-2", "old-3"])] } } });
  await s.save("h", "https://h.example");
  // Receipts outlive a locally deleted submission: replaying those remote IDs must not recreate it.
  s.deps = { ...s.deps, receipts: { claim: async () => false } };
  const composed = composeFormSubmissions(s.deps, { kit: {} as DeployHostKit });

  const result = await composed.pull.pull({ workspaceId: W });
  await composed.autoPull.drained();

  assert.deepEqual(result.forms, [{ formId: "f1", formSlug: "waitlist", imported: 0, alreadyImported: 3, unmapped: 0, failed: 0 }]);
  assert.deepEqual(result.totals, { imported: 0, alreadyImported: 3, unmapped: 0, failed: 0 });
  assert.deepEqual(result.destinations.map(({ targetId, pulled, imported, duplicates, acknowledged }) => ({ targetId, pulled, imported, duplicates, acknowledged })),
    [{ targetId: "h", pulled: 3, imported: 0, duplicates: 3, acknowledged: 3 }]);
  assert.deepEqual(s.acks, { h: ["old-1", "old-2", "old-3"] });
  assert.deepEqual(s.rows, []);
  assert.deepEqual(s.outboxReads, []);
});

test("security: a pull that one receiver's lease refused while another ran reports ran, with the refusal on that receiver", async () => {
  const held = heldHost();
  const s = setup({ hosts: { "a-held": held.host, "b-free": { pages: [page(["b1"])] } } });
  await s.save("a-held", "https://a.example");
  await s.save("b-free", "https://b.example");
  const port = composeFormSubmissions(s.deps, { kit: {} as DeployHostKit }).pull;
  const first = port.pull({ workspaceId: W }, { targetId: "a-held" });
  await held.inFlight;

  const second = await port.pull({ workspaceId: W });
  held.release();
  await first;
  await settle();

  assert.deepEqual(second.destinations.map((report) => [report.targetId, report.refused, report.imported]), [["a-held", "already-running", 0], ["b-free", undefined, 1]]);
  assert.equal(second.ran, true);
  assert.match(second.message, /https:\/\/a\.example: a pull from this site is already running/);
});

// ---- Round 3: the form-less key reads, the no-receiver line, the minted key, and the pull's fallbacks. ----

test("a form-less site previews hosting only once this host's key is saved, and prepare hands back that saved key", async () => {
  const s = setup({ hosts: {} });
  s.deps = { ...s.deps, formDefinitionRepo: { ...s.deps.formDefinitionRepo, list: async () => [] } };
  const destination = composeFormSubmissions(s.deps).destination;
  const input = { workspaceId: W, hostingTargetId: "host-a", projectName: "demo", kit: {} as DeployHostKit };

  assert.deepEqual([await destination.previewInput(input), await destination.prepare(input)], [{}, { hosting: { forms: [] } }]);
  await s.save("host-b", "https://b.example");
  assert.deepEqual(await destination.previewInput(input), {}, "another host's key is not this host's");
  await s.save("host-a", "https://a.example");

  assert.deepEqual(await destination.previewInput(input), { hosting: { forms: [] } });
  assert.deepEqual(await destination.prepare(input), { hosting: { forms: [], secret: "k".repeat(43) } });
});

test("a site with forms and no receiver for this host previews off, naming the reason and the next step", async () => {
  const s = setup({ hosts: {} });
  s.deps = { ...s.deps, loadFormDestinations: async () => ({ list: () => [], get: () => undefined, resolve: () => undefined, refusals: [] }) };

  const preview = await composeFormSubmissions(s.deps).destination.previewInput({ workspaceId: W, hostingTargetId: "host-a", projectName: "demo", kit: {} as DeployHostKit });

  assert.equal(preview.formSubmissions?.status, "off");
  assert.equal(preview.formSubmissions?.message, "Form submissions: off, because no installed form destination receives submissions on hosting target host-a. Submissions on the published site will not reach Tovu. Install or turn on a form destination, or set the site's form receiver (core.forms receiver), then preview again.");
});

test("a co-hosted publish reuses this site's saved receiver key from its own credentials", async () => {
  const s = setup({ hosts: {} });
  const cohosted = { descriptor: { id: "dest", label: "Dest", module: "d.mjs", receive: "co-hosted" as const, hosts: ["host-a"] }, pluginId: "p", module: {} };
  s.deps = { ...s.deps, loadFormDestinations: async () => ({ list: () => [cohosted], get: () => cohosted, resolve: () => cohosted, refusals: [] }) };
  await s.save("host-a", "https://a.example");

  const plan = await composeFormSubmissions(s.deps).destination.prepare({ workspaceId: W, hostingTargetId: "host-a", projectName: "demo", kit: {} as DeployHostKit });

  assert.deepEqual(plan.hosting?.forms.map((form) => form.slug), ["waitlist"]);
  assert.equal(plan.hosting?.secret, "k".repeat(43));
});

test("the composed publish port saves a new receiver key only after publication and reuses it on republish", async () => {
  const s = setup({ hosts: {} });
  const entry: NonNullable<ReturnType<FormDestinationRegistry["get"]>> = {
    descriptor: { id: "receiver", label: "Receiver", module: "receiver.mjs", receive: "co-hosted", hosts: ["host-new"] },
    pluginId: "receiver-plugin", module: {},
  };
  const loads: unknown[] = [];
  s.deps = { ...s.deps, loadFormDestinations: async input => {
    loads.push(input);
    return { list: () => [entry], get: id => id === "receiver" ? entry : undefined,
      resolve: ({ scope }) => scope === "host-new" ? entry : undefined, refusals: [] };
  } };
  const destination = composeFormSubmissions(s.deps).destination;
  const input = { workspaceId: W, hostingTargetId: "host-new", projectName: "launch", kit: {} as DeployHostKit };
  const first = await destination.prepare(input);
  assert.deepEqual(first.hosting?.forms.map(form => form.slug), ["waitlist"]);
  const secret = first.hosting?.secret;
  assert.equal(typeof secret, "string");
  assert.match(secret!, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(await listCustomCredentials(s.deps.credentials, { workspaceId: W }), []);

  await first.save!({ url: "https://new.example/contact" });
  const saved = await resolveCustomCredentialByLabel(s.deps.credentials, { workspaceId: W, label: "Form submissions key: host-new" });
  assert.deepEqual({ token: saved?.connection.token, baseUrl: saved?.baseUrl, category: saved?.category },
    { token: secret, baseUrl: "https://new.example", category: "hosting" });
  const second = await destination.prepare(input);
  assert.equal(second.hosting?.secret, secret);
  await second.save!({ url: "https://renamed.example/forms" });
  const renamed = await resolveCustomCredentialByLabel(s.deps.credentials, { workspaceId: W, label: "Form submissions key: host-new" });
  assert.deepEqual({ id: renamed?.id, token: renamed?.connection.token, baseUrl: renamed?.baseUrl },
    { id: saved!.id, token: secret, baseUrl: "https://renamed.example" });
  assert.equal((await listCustomCredentials(s.deps.credentials, { workspaceId: W })).length, 1);
  assert.deepEqual(loads, [{ workspaceId: W }, { workspaceId: W }]);
});

test("an external receiver's saved connection without a username reaches its preview without a username field", async () => {
  const s = setup({ hosts: {} });
  const credentials: unknown[] = [];
  const entry: NonNullable<ReturnType<FormDestinationRegistry["get"]>> = {
    descriptor: { id: "external-inbox", label: "External inbox", module: "receiver.mjs", receive: "external", credentialLabel: "Inbox key" },
    pluginId: "external",
    module: { preview: async (input) => { credentials.push(input.credential); return { status: "on", forms: 1, message: "on", changes: [] }; } },
  };
  const repo = new InMemorySettingsRepo();
  const settings = { repo, clock: s.deps.clock, ids: s.deps.idGen, principals: { findActiveById: async () => null },
    authorize: async () => ({ allowed: true, reason: "test" }) };
  await ensureFormDestinationSetting({ deps: { ...settings, settingsRepo: repo, ensureSettingDefinitions }, systemPrincipalId: "system" });
  await set({ deps: settings, input: { namespace: "core.forms", key: "receiver", scope: "workspace", workspaceId: W, value: "external-inbox", callerPrincipalId: "owner" } });
  s.deps = { ...s.deps, settingsRepo: repo, loadFormDestinations: async () => ({ list: () => [entry], get: () => entry, resolve: () => undefined, refusals: [] }) };
  await createCustomCredential(s.deps.credentials, { workspaceId: W, label: "Inbox key", category: "hosting", baseUrl: "https://inbox.example", connection: { token: "inbox-token" } });

  await composeFormSubmissions(s.deps).destination.previewInput({ workspaceId: W, hostingTargetId: "host-a", projectName: "demo", kit: {} as DeployHostKit });

  assert.deepEqual(credentials, [{ token: "inbox-token", baseUrl: "https://inbox.example" }]);
});

test("a pull given no kit hands the destination a deploy host kit of its own", async () => {
  const s = setup({ hosts: {} });
  const kits: unknown[] = [];
  const module = { pull: async ({ kit }: { kit: unknown }) => { kits.push(kit); return { items: [], nextAfter: 0, hasMore: false }; }, ack: async () => ({ acknowledged: 0 }) };
  s.deps = { ...s.deps, loadFormDestinations: async () => ({ resolve: () => ({ module }), get: () => undefined, list: () => [], refusals: [] }) as unknown as FormDestinationRegistry };
  await s.save("h", "https://h.example");

  const result = await composeFormSubmissions(s.deps).pull.pull({ workspaceId: W });

  assert.equal(result.destinations[0]?.error, undefined);
  assert.equal(kits.length, 1);
  // The default deploy host kit's timeout classes reach the destination through the pull's bounded kit.
  assert.equal(typeof (kits[0] as { timeouts?: { QUICK?: unknown } }).timeouts?.QUICK, "number");
});

test("a receiver that throws a non-Error is reported and logged by its string form, to console.error when no logError is given", async (t) => {
  const s = setup({ hosts: { h: { pull: async () => { throw "host is down"; } } } });
  await s.save("h", "https://h.example");
  const logged: string[] = [];
  t.mock.method(console, "error", (line: string) => { logged.push(line); });

  const result = await composeFormSubmissions(s.deps, { kit: {} as DeployHostKit }).pull.pull({ workspaceId: W });

  assert.match(result.destinations[0]?.error ?? "", /^pulling form submissions from https:\/\/h\.example stopped: host is down\. .* If it fails again, report reference \S+: the site's server log has the details\.$/);
  assert.equal(logged.length, 1);
  assert.match(logged[0]!, /^\[form-submissions\] pull from https:\/\/h\.example \(h\) failed, reference \S+: host is down$/);
});

test("a failure whose Error has no stack is logged by its message, with the key still redacted", async () => {
  const s = setup({ hosts: { h: { pull: async () => { const error = new Error(`refused ${"k".repeat(43)}`); error.stack = undefined; throw error; } } } });
  await s.save("h", "https://h.example");
  const logged: string[] = [];

  await composeFormSubmissions(s.deps, { kit: {} as DeployHostKit, logError: (line) => logged.push(line) }).pull.pull({ workspaceId: W });

  assert.equal(logged.length, 1);
  assert.match(logged[0]!, /failed, reference \S+: refused \[redacted\]$/);
});

test("committed pages still notify when reporting a later page failure throws", async () => {
  const s = setup({ hosts: { h: { pages: [{ ...page(["ok-1"]), hasMore: true }, page(["bad-1"])] } } });
  await s.save("h", "https://h.example");
  let claims = 0;
  s.deps = { ...s.deps, receipts: { claim: async () => {
    if (++claims === 2) throw new Error("store offline");
    return true;
  } } };
  let notified = 0;
  await s.deps.bus.subscribe({ eventName: "form.submission.received", handler: async () => { notified += 1; } });
  const composed = composeFormSubmissions(s.deps, { kit: {} as DeployHostKit, logError: () => { throw new Error("log unavailable"); } });
  await assert.rejects(composed.pull.pull({ workspaceId: W }), /log unavailable/);
  await composed.autoPull.drained();
  assert.equal(notified, 1);
});
