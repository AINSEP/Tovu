import type { PluginCredentialCard } from "@jini-ai/core/contracts/credentials";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test, { after } from "node:test";

import { loadSearchProviderContributionsFromSource } from "../../search-provider-registry.js";
import { parsePluginCredentialCards } from "@jini-ai/agent-plugins/connect";
import { bundledContributionSources } from "../../bundled-contribution-sources.js";
import { parseMailAdaptersFile } from "../../mail-adapter-registry.js";
import { composedBundledSourceRoot } from "../fixtures/bundled-source-root.js";

// The shipped bundle: Tovu's content plugins plus every selected @jini-ai/agent-plugins/<id> (resend since D-W5).
const bundle = await composedBundledSourceRoot();
after(() => bundle.dispose());
const sourceRoot = bundle.root;
const filename = "jini-mail-adapters.json";
const sources = bundledContributionSources({ sourceRoot, filename });

function findDomainCredentialCard(
  { cards, saveKind, targetId }: { cards: readonly PluginCredentialCard[]; saveKind: "publish-host" | "source-control"; targetId: string },
  _optional: Record<string, never> = {},
): PluginCredentialCard | undefined {
  return cards.find(card => card.saveKind === saveKind && (card.saveTarget ?? card.providerId) === targetId);
}

function assertDomainCredentialFields(
  { card, fieldCount, at }: { card: PluginCredentialCard; fieldCount: number; at: string },
  _optional: Record<string, never> = {},
): void {
  assert.deepEqual(card.fields ?? [], []);
  assert.ok(fieldCount > 0, `${at}: domain form needs credential fields`);
}

test("domain card check uses the save kind and explicit target before falling back to the provider id", () => {
  const copy = { category: "source-control", label: "Git host", title: "Connect", intro: "Save a key", keyHint: "Token", baseUrl: "https://git.example.test" };
  const parsed = parsePluginCredentialCards({ raw: JSON.stringify({ extensions: { jini: { credentialCards: [
    { ...copy, target: "default-route", saveKind: "source-control" },
    { ...copy, target: "aliased-card", saveKind: "source-control", saveTarget: "explicit-route", fields: [] },
    { ...copy, target: "hosting-card", saveKind: "publish-host", saveTarget: "default-route" },
  ] } } }) });
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.equal(parsed.descriptors.length, 3);
  assert.equal(findDomainCredentialCard({ cards: parsed.descriptors, saveKind: "source-control", targetId: "default-route" }), parsed.descriptors[0]);
  assert.equal(findDomainCredentialCard({ cards: parsed.descriptors, saveKind: "source-control", targetId: "explicit-route" }), parsed.descriptors[1]);
  assert.equal(findDomainCredentialCard({ cards: parsed.descriptors, saveKind: "publish-host", targetId: "default-route" }), parsed.descriptors[2]);
  assert.equal(findDomainCredentialCard({ cards: parsed.descriptors, saveKind: "source-control", targetId: "aliased-card" }), undefined);
  assert.equal(findDomainCredentialCard({ cards: parsed.descriptors, saveKind: "source-control", targetId: "hosting-card" }), undefined);
  assert.equal(findDomainCredentialCard({ cards: parsed.descriptors, saveKind: "publish-host", targetId: "explicit-route" }), undefined);
  assert.equal(findDomainCredentialCard({ cards: [], saveKind: "source-control", targetId: "default-route" }), undefined);
  const [implicit, explicit] = parsed.descriptors;
  assert.ok(implicit);
  assert.ok(explicit);
  assertDomainCredentialFields({ card: implicit, fieldCount: 1, at: "default-route" });
  assertDomainCredentialFields({ card: explicit, fieldCount: 2, at: "explicit-route" });
  assert.throws(() => assertDomainCredentialFields({ card: implicit, fieldCount: 0, at: "default-route" }), {
    name: "AssertionError", message: "default-route: domain form needs credential fields",
  });
});

test("bundled mail credential card check discovers contribution packages", () => {
  assert.ok(sources.length > 0, "a missing content root must not turn this check into a silent pass");
});

for (const { pluginId, packageRoot } of sources) {
  test(`${pluginId}: every labelled mail adapter supplies its own usable credential card`, () => {
    const parsed = parseMailAdaptersFile({ raw: readFileSync(path.join(packageRoot, filename), "utf8") });
    assert.equal(parsed.ok, true, `${pluginId}/${filename} must parse`);
    assert.ok(parsed.descriptors.length > 0, `${pluginId} must declare its mail adapters`);
    for (const descriptor of parsed.descriptors) {
      // The parser supplies a default credentialLabel too: omitting the label must not evade the rule.
      assert.ok(descriptor.credentialLabel.trim(), `${pluginId}/${descriptor.id}: missing saved label`);
      assert.equal(descriptor.credentialCardRefusal, undefined, `${pluginId}/${descriptor.id}: invalid card`);
      assert.ok(descriptor.credentialCard, `${pluginId}/${descriptor.id}: credentialLabel requires credentialCard`);
      for (const field of ["title", "intro", "helpUrl", "helpLabel", "keyHint", "baseUrl"] as const) {
        assert.ok(descriptor.credentialCard[field]?.trim(), `${pluginId}/${descriptor.id}: missing credentialCard.${field}`);
      }
    }
  });
}

// Every contribution that accepts a user key uses the same manifest declaration.
const packages = bundledContributionSources({ sourceRoot, filename: 'plugin.json' });
for (const { pluginId, packageRoot } of packages) {
  test(`${pluginId}: declared key and sign-in cards have usable copy and contribution fields`, async () => {
    const raw = readFileSync(path.join(packageRoot, 'plugin.json'), 'utf8');
    const parsed = parsePluginCredentialCards({ raw });
    assert.equal(parsed.ok, true, JSON.stringify(parsed));
    for (const card of parsed.descriptors) {
      for (const field of ['providerId', 'label', 'category', 'title', 'intro', 'keyHint'] as const) assert.ok(card[field]?.trim(), `${pluginId}: missing ${field}`);
      // A provider settings card's destinations are its provider plugin's declared settings; the parser forbids a baseUrl.
      if (card.saveKind === 'provider-settings') assert.ok(card.saveTarget, `${pluginId}: provider settings card needs its provider plugin`);
      else assert.ok(card.baseUrl || card.fields?.some(f => f.name === 'baseUrl' && f.required), `${pluginId}: missing API origin`);
      if (card.helpUrl) assert.ok(card.helpLabel?.trim(), `${pluginId}: missing help label`);
      if (card.saveKind === 'oauth') assert.ok(card.permissions?.trim(), `${pluginId}: missing sign-in permissions`);
    }
    for (const [filename, key, saveKind] of [['jini-deploy-targets.json', 'targets', 'publish-host'], ['jini-source-control.json', 'providers', 'source-control']] as const) {
      const file = path.join(packageRoot, filename);
      if (!existsSync(file)) continue;
      for (const descriptor of JSON.parse(readFileSync(file, 'utf8'))[key]) {
        if (!descriptor.credential) continue;
        const card = findDomainCredentialCard({ cards: parsed.descriptors, saveKind, targetId: descriptor.id });
        assert.ok(card, `${pluginId}/${descriptor.id}: credential contribution requires its own card`);
        // Publish-host and source-control forms read their fields from the domain descriptor.
        // The manifest parser forbids parallel field declarations on these routing cards.
        assertDomainCredentialFields({ card, fieldCount: descriptor.credential.fields.length, at: `${pluginId}/${descriptor.id}` });
      }
    }
    if (existsSync(path.join(packageRoot, 'jini-search-providers.json'))) {
      const providers = await loadSearchProviderContributionsFromSource({ pluginId, packageRoot });
      assert.deepEqual(providers.refusals, []);
      // Published Jini shape: each item carries its definition ({ id, provider }), not module/descriptor.
      for (const { definition } of providers.items) if (definition.provider.credentialKeys.length > 0) {
        assert.ok(parsed.descriptors.some(card => card.providerId === definition.id && card.saveKind === 'api'), `${pluginId}: keyed search provider needs a card`);
      }
    }
    for (const filename of ['jini-deploy-ops.json', 'jini-credential-schemes.json']) {
      if (existsSync(path.join(packageRoot, filename))) assert.ok(parsed.descriptors.some(card => card.saveKind === 'api'), `${pluginId}: operations and token schemes need a card`);
    }
    const mcp = path.join(packageRoot, 'mcp.json');
    if (existsSync(mcp)) for (const config of Object.values(JSON.parse(readFileSync(mcp, 'utf8')).mcpServers) as Array<{ tokenAuth?: unknown; authMode?: string }>) {
      if (config.tokenAuth) assert.ok(parsed.descriptors.some(c => c.saveKind === 'agent-plugin-token'), `${pluginId}: token fallback needs a card`);
    }
  });
}
