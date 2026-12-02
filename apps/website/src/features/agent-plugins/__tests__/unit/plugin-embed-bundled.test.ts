/** OPUS-REVIEW T1: all bundled templates share CMS's single fragment/slot policy owner. */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parseAgentPluginManifest } from "@jini-ai/agent-plugins/manifest";
import { validateAgentPluginExportProps } from "@jini-ai/agent-plugins/core/export-props";
import { fillPluginExportTemplate } from "@jini-ai/cms/widgets/html";
import type { AgentPluginExport } from "@jini-ai/core/contracts/site/agent-plugins-manifest";
import { SELECTED_AGENT_PLUGIN_PACKAGES } from "../../bundled-catalog.js";
import { agentPluginSourceDir } from "../../../../../../../development/test-support/agent-plugin-source.mjs";

type Schema = NonNullable<AgentPluginExport["props"]["properties"]>[string];
function sample(schema: Schema): unknown {
  switch (schema.type) {
    case "object": return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, value]) => [key, sample(value)]));
    case "array": return [];
    case "string": return schema.enum?.[0] ?? "x".repeat(schema.minLength ?? 0);
    case "boolean": return false;
    case "null": return null;
    default: return schema.minimum ?? 0;
  }
}

test("T1: render each bundled export through the real slot filler and fragment validator", async () => {
  const root = new URL("../../../../../../../content/agent-plugins/", import.meta.url);
  const contentIds = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name);
  const rendered = new Map<string, string>();
  // Selected packages own exports after extraction; scanning only content can silently test none.
  for (const pluginId of new Set([...contentIds, ...SELECTED_AGENT_PLUGIN_PACKAGES.keys()])) {
    const packageRoot = agentPluginSourceDir({ pluginId });
    const manifestPath = path.join(packageRoot, "plugin.json");
    const raw = await readFile(manifestPath, "utf8").catch(error => { if (error.code === "ENOENT") return "null"; throw error; });
    const value = JSON.parse(raw);
    if (!value?.extensions?.jini?.exports) continue;
    const parsed = parseAgentPluginManifest({ value });
    assert.ok(parsed.ok, `${pluginId}: invalid export manifest`);
    if (!parsed.ok) continue;
    for (const [component, definition] of Object.entries(parsed.manifest.exports ?? {})) {
      const props = sample(definition.props) as Record<string, unknown>;
      for (const name of definition.urlProps ?? []) {
        const origin = definition.externalHosts?.frame?.[0];
        assert.equal(typeof origin, "string", `${pluginId}/${component}: URL prop needs a declared origin`);
        props[name] = `${origin}/example`;
      }
      assert.equal(validateAgentPluginExportProps({ definition, props }), null);
      const host: Record<string, unknown> = Object.fromEntries(Object.keys(definition.hostLinks ?? {}).map(slot => [slot, "/api/host-controlled/start"]));
      host.assets = Object.fromEntries(Object.entries(definition.assets ?? {}).map(([slot, file]) => [slot, `/api/agent-plugin-exports/v1/${pluginId}/${component}/${file}`]));
      const html = fillPluginExportTemplate({ definition: { plugin: parsed.manifest.id!, component, ...definition, props,
        template: await readFile(path.join(packageRoot, definition.template), "utf8"), host,
        frameHosts: definition.externalHosts?.frame ?? [], scriptData: (definition.scripts?.length ?? 0) > 0 } });
      assert.ok(html.length, `${pluginId}/${component}: empty template`);
      assert.doesNotMatch(html, /data-embed-config|<script|<style/);
      rendered.set(`${pluginId}/${component}`, html);
    }
  }
  // Positive controls make a missing package or empty export scan fail, and pin real slot output.
  const google = rendered.get("google-login/sign-in-button")!;
  assert.match(google, /href="\/api\/host-controlled\/start"/);
  assert.match(google, /src="\/api\/agent-plugin-exports\/v1\/google-login\/sign-in-button\/exports\/google-g\.svg"/);
  assert.match(google, /plugin-google-login-sign-in-button--light/);
  assert.match(google, /Sign in with Google/);
  const calendly = rendered.get("calendly/booking-calendar")!;
  assert.match(calendly, /<iframe\b[^>]*data-src="https:\/\/calendly\.com\/example"/);
  assert.match(calendly, /href="https:\/\/calendly\.com\/example"/);
  assert.match(calendly, /data-jini-consent="\[&quot;functional&quot;\]"/);
});
