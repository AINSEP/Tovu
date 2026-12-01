/** OPUS-REVIEW T1: all bundled templates share CMS's single fragment/slot policy owner. */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parseAgentPluginManifest } from "@jini-ai/agent-plugins/manifest";
import { validateAgentPluginExportProps } from "@jini-ai/agent-plugins/core/export-props";
import { fillPluginExportTemplate } from "@jini-ai/cms/widgets/html";
import { agentPluginSourceDir } from "../../../../../../../development/test-support/agent-plugin-source.mjs";
import { SELECTED_AGENT_PLUGIN_PACKAGES } from "../../bundled-catalog.js";
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "../../identity-read-policy.js";

// Real URL and enum values exercise the shipped contracts; schema-shaped filler text hid invalid links.
const exportProps: Readonly<Record<string, Record<string, unknown>>> = {
  "google-login/sign-in-button": { variant: "light" },
  "calendly/booking-calendar": { url: "https://calendly.com/example/consultation" },
};

test("T1: render each bundled export through the real slot filler and fragment validator", async () => {
  const root = new URL("../../../../../../../content/agent-plugins/", import.meta.url);
  const contentIds = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name);
  const rendered = new Map<string, string>();
  for (const pluginId of new Set([...contentIds, ...SELECTED_AGENT_PLUGIN_PACKAGES.keys()])) {
    const packageRoot = agentPluginSourceDir({ pluginId });
    const raw = await readFile(path.join(packageRoot, "plugin.json"), "utf8");
    const value = JSON.parse(raw);
    const parsed = parseAgentPluginManifest({ value }, TOVU_AGENT_PLUGIN_IDENTITY_READ);
    assert.ok(parsed.ok, `${pluginId}: invalid export manifest: ${JSON.stringify(parsed)}`);
    for (const [component, definition] of Object.entries(parsed.manifest.exports ?? {})) {
      const key = `${pluginId}/${component}`;
      const props = exportProps[key];
      assert.ok(props, `${key}: add realistic props for the newly shipped export`);
      assert.equal(validateAgentPluginExportProps({ definition, props }), null);
      const host: Record<string, unknown> = Object.fromEntries(Object.keys(definition.hostLinks ?? {}).map(slot => [slot, "/api/host-controlled/start"]));
      host.assets = Object.fromEntries(Object.entries(definition.assets ?? {}).map(([slot, file]) => [slot, `/api/agent-plugin-exports/v1/${pluginId}/${component}/${file}`]));
      const html = fillPluginExportTemplate({ definition: { plugin: parsed.manifest.id!, component, ...definition, props,
        template: await readFile(path.join(packageRoot, definition.template), "utf8"), host } });
      assert.ok(html.length, `${key}: empty template`);
      assert.doesNotMatch(html, /data-embed-config|<script|<style/);
      assert.doesNotMatch(html, /\{\{(?:props|host)\./, `${key}: unfilled template slot`);
      rendered.set(key, html);
    }
  }
  const signIn = rendered.get("google-login/sign-in-button");
  const booking = rendered.get("calendly/booking-calendar");
  assert.ok(signIn, "Google's sign-in export must be rendered");
  assert.ok(booking, "Calendly's booking export must be rendered");
  assert.match(signIn, /href="\/api\/host-controlled\/start"/);
  assert.match(signIn, /Sign in with Google/);
  assert.match(booking, /src="https:\/\/calendly\.com\/example\/consultation"/);
});
