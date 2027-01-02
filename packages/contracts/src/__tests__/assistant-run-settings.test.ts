import assert from "node:assert/strict";
import test from "node:test";
import { ASSISTANT_SETTING_SOURCES, assistantRunSettingFields, resolveAssistantRunSettings } from "../assistant-run-settings.js";

const host = { homeDir: "/home/op", fileExists: (path: string) => path === "/home/op/.claude/hooks/no-system-search" };

test("personal settings off excludes every personal settings layer", () => {
  assert.deepEqual(assistantRunSettingFields({ userSettings: false, ...host }), { settingSources: ASSISTANT_SETTING_SOURCES, settings: resolveAssistantRunSettings(host) });
});

test("personal settings on leaves the layers to the CLI and keeps the host's own settings", () => {
  const fields = assistantRunSettingFields({ userSettings: true, ...host });
  assert.equal("settingSources" in fields, false);
  assert.equal(JSON.parse(fields.settings).autoMemoryEnabled, false);
  assert.equal(JSON.parse(fields.settings).hooks.PreToolUse[0].matcher, "Bash|Glob|Grep");
});
