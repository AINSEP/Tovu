import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

const theme = new URL("../../../../../../content/themes/static/tovu-theme/", import.meta.url);

test("a blank attempt preserves the prior search and cursor for pagination and retry", async (t) => {
  const html = readFileSync(new URL("render/partials/nav.html", theme), "utf8");
  const js = readFileSync(new URL("scripts/main.js", theme), "utf8");
  const origin = "https://site.example";
  const dom = new JSDOM(html, { url: origin, runScripts: "outside-only" });
  t.after(() => dom.window.close());

  const { document } = dom.window;
  const dialog = document.querySelector<HTMLDialogElement>("[data-site-search]")!;
  dialog.showModal = () => { dialog.open = true; };
  const replies = [
    new Response(JSON.stringify({ hits: [{ url: "/first", title: "First" }], nextCursor: "page-2" })),
    new Response(null, { status: 503 }),
    new Response(JSON.stringify({ hits: [{ url: "/second", title: "Second" }], nextCursor: null })),
  ];
  const requested: { query: string | null; cursor: string | null }[] = [];
  dom.window.fetch = async (url: string) => {
    const params = new URL(url, origin).searchParams;
    requested.push({ query: params.get("q"), cursor: params.get("cursor") });
    return replies.shift()!;
  };
  dom.window.eval(js);

  const open = document.querySelector<HTMLButtonElement>("[data-site-search-open]")!;
  assert.equal(open.hidden, false);
  open.click();
  assert.equal(dialog.open, true);
  const form = dialog.querySelector<HTMLFormElement>('[role="search"]')!;
  const input = form.querySelector<HTMLInputElement>('[name="q"]')!;
  const more = dialog.querySelector<HTMLButtonElement>("[data-site-search-more]")!;
  const status = dialog.querySelector('[role="status"]')!;
  const titles = () => Array.from(dialog.querySelectorAll("[data-site-search-results] a"), link => link.textContent);
  const submit = () => form.dispatchEvent(new dom.window.Event("submit", { cancelable: true }));

  input.value = " initial ";
  submit();
  await setImmediate();
  assert.deepEqual(titles(), ["First"]);
  assert.equal(more.hidden, false);

  input.value = "   ";
  submit();
  assert.equal(input.value, "");
  assert.deepEqual(requested, [{ query: "initial", cursor: null }]);
  more.click();
  await setImmediate();
  assert.deepEqual(requested.at(-1), { query: "initial", cursor: "page-2" });
  assert.match(status.textContent ?? "", /unavailable/);
  assert.deepEqual(titles(), ["First"]);
  assert.equal(more.disabled, false);

  more.click();
  await setImmediate();
  assert.deepEqual(requested, [
    { query: "initial", cursor: null },
    { query: "initial", cursor: "page-2" },
    { query: "initial", cursor: "page-2" },
  ]);
  assert.deepEqual(titles(), ["First", "Second"]);
  assert.equal(more.hidden, true);
});
