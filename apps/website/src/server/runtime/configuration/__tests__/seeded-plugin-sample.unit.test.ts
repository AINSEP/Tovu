import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { definePlugin, HOOK_CONTENT_ENTRY_BEFORE_SAVE, type Plugin } from "@tovu/sdk";

import { seededPosts } from "../seed.js";

/** The code samples on a copy of the seeded "The Plugin API" page. */
function codeSamples(posts: readonly { id: string; bodyJson?: unknown }[]): string[] {
  const body = posts.find((post) => post.id === "post-plugin-api")?.bodyJson as { content: { type: string; content?: { text?: string }[] }[] };
  return body.content.filter((node) => node.type === "codeBlock").map((node) => node.content?.[0]?.text ?? "");
}

const template = JSON.parse(fs.readFileSync(new URL("../../../../../../../content/templates/starter/seed-content.json", import.meta.url), "utf8")) as {
  entries: { id: string; bodyJson?: unknown }[];
};

for (const [copy, posts] of [["built-in seed", seededPosts], ["starter template", template.entries]] as const) {
  test(`the plugin sample in the ${copy} runs against the SDK it shows`, async () => {
    const [sample, ...others] = codeSamples(posts);
    assert.deepEqual(others, []);
    const runnable = sample!.replace(/^import .*$/m, "").replace("export default", "return");
    const plugin = new Function("definePlugin", "HOOK_CONTENT_ENTRY_BEFORE_SAVE", "countWords", runnable)(
      definePlugin, HOOK_CONTENT_ENTRY_BEFORE_SAVE, () => 3,
    ) as Plugin;

    const filters: [string, (entry: unknown) => unknown][] = [];
    await plugin.definition.setup({ addFilter: (name: string, filter: (entry: unknown) => unknown) => filters.push([name, filter]) } as never);

    assert.deepEqual(filters.map(([name]) => name), [HOOK_CONTENT_ENTRY_BEFORE_SAVE]);
    assert.deepEqual(await filters[0]![1]({ bodyJson: {} }), { wordCount: 3 });
  });
}
