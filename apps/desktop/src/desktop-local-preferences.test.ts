import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { configureDesktopAutomation, DEFAULT_DESKTOP_AUTOMATION_PORT, readLocalPreference, writeLocalPreference } from "./desktop-local-preferences.ts";
import { createSitesMcpToolHost, runSitesMcpTool } from "./sites-mcp-tools.ts";
import { bootInstalledDesktopFailureRecords } from "./desktop-failure-records.ts";

test("launch sets the default port, strips an address override, and honors both the switch and the explicit port", () => {
  for (const [enabled, explicit, expected] of [
    [true, undefined, String(DEFAULT_DESKTOP_AUTOMATION_PORT)], [false, undefined, undefined],
    [true, "9313", "9313"], [false, "9313", "9313"],
  ] as const) {
    const switches = new Map([["remote-debugging-address", "0.0.0.0"]]);
    if (explicit) switches.set("remote-debugging-port", explicit);
    configureDesktopAutomation({ enabled, commandLine: {
      hasSwitch: name => switches.has(name), removeSwitch: name => { switches.delete(name); },
      appendSwitch: (name, value) => { switches.set(name, value); },
    } });
    assert.equal(switches.get("remote-debugging-port"), expected);
    assert.equal(switches.has("remote-debugging-address"), false);
  }
});

test("the Desktop MCP exposes and persists both next-launch settings", async t => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-settings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const preferencePath = join(dir, "preferences.json");
  const changed: string[] = [];
  const context = { preferencePath, projectsPath: join(dir, "sites.json"), beforeAddedRows() {}, revealPath: async () => {},
    preferenceChanged: ({ key, enabled }: { key: string; enabled: boolean }) => changed.push(`${key}=${enabled}`) };
  const toolHost = createSitesMcpToolHost({ context });
  assert.deepEqual(toolHost.tools.slice(-2).map(tool => [tool.name, tool.annotations?.readOnlyHint]),
    [["get_desktop_setting", true], ["set_desktop_setting", false]]);
  for (const setting of ["desktopAutomation", "localFailureRecords"] as const) {
    const get = () => runSitesMcpTool({ name: "get_desktop_setting", args: { setting }, context });
    assert.equal((await get()).structuredContent.enabled, true);
    const saved = await runSitesMcpTool({ name: "set_desktop_setting", args: { setting, enabled: false }, context });
    assert.deepEqual(saved.structuredContent, { setting, enabled: false, appliesOn: "next-launch" });
    assert.match(saved.content[0]!.text, /next launch/);
    assert.equal(readLocalPreference({ preferencePath, key: setting }), false);
    writeLocalPreference({ preferencePath, key: setting, enabled: true });
    assert.equal((await get()).structuredContent.enabled, true);
  }
  assert.deepEqual(changed, ["desktopAutomation=false", "localFailureRecords=false"]);
});

test("packaged recording uses the staged payload and an unavailable module does not stop startup", async () => {
  const payloadRoot = join(tmpdir(), "payload-fixture");
  const notices: string[] = [];
  const result = await bootInstalledDesktopFailureRecords({ payloadRoot, dataDir: tmpdir(), enabled: true }, {
    load: async url => {
      assert.ok(url.endsWith("/dist/src/server/runtime/composition/local-failure-records.js"));
      throw new Error("fixture load failure");
    },
    warn: message => notices.push(message),
  });
  assert.equal(result, undefined);
  assert.match(notices[0] ?? "", /could not start local failure recording.*fixture load failure/);
});
