import assert from "node:assert/strict";
import test from "node:test";

import type { ProviderConfigSource } from "@jini-ai/core/contracts/site/composition-provider-config-source";

import { saveProviderSettings } from "../provider-settings-save.js";

type Saved = { settings: Readonly<Record<string, string>>; secrets: Readonly<Record<string, string>> };

const fields = [
  { name: "region", label: "Region", secret: false },
  { name: "bucket", label: "Bucket", secret: false },
] as never as Parameters<typeof saveProviderSettings>[0]["fields"];

function memoryConfig({ failFirstWrite = false } = {}) {
  let row: Saved | null = null;
  let failing = failFirstWrite;
  const config = {
    read: async () => row,
    write: async ({ config: next }: { config: Saved }) => {
      if (failing) { failing = false; throw new Error("disk full"); }
      row = next;
    },
    usage: async () => ({ usedByThisSite: true }),
  } as never as ProviderConfigSource;
  return { config, row: () => row };
}

test("two saves of one plugin's settings at the same time keep both changes", async () => {
  const { config, row } = memoryConfig();
  await Promise.all([
    saveProviderSettings({ config, pluginId: "acme", fields, values: { region: "eu" } }),
    saveProviderSettings({ config, pluginId: "acme", fields, values: { bucket: "media" } }),
  ]);
  assert.deepEqual(row()?.settings, { region: "eu", bucket: "media" });
});

test("a save that failed does not hold up the next one", async () => {
  const { config, row } = memoryConfig({ failFirstWrite: true });
  const first = saveProviderSettings({ config, pluginId: "acme", fields, values: { region: "eu" } });
  const second = saveProviderSettings({ config, pluginId: "acme", fields, values: { bucket: "media" } });
  await assert.rejects(first, /disk full/);
  await second;
  assert.deepEqual(row()?.settings, { bucket: "media" });
});
