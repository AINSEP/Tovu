import type { APIRequestContext, Browser } from "@playwright/test";

/**
 * @file Made-up content for the screenshot pass: 30+ rows per list, one 120-character title with no
 * spaces. Every step is best-effort and records its own failure, so one refused write costs one
 * list, not the run.
 */
const API = "/api/admin/v1";
const WS = `${API}/workspaces/workspace-local`;
export const LONG = "Unbrokenheadline".repeat(8).slice(0, 120);
const WORDS = ["Garden", "Harbor", "Lantern", "Meadow", "Orchard", "Pebble", "Quarry", "River", "Saddle", "Thicket"];
const NOUNS = ["notes", "guide", "journal", "recipes", "update"];
const title = (i: number) => (i === 0 ? LONG : `${WORDS[i % 10]} ${NOUNS[i % 5]} ${i}`);
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

export interface Seeded { ids: Record<string, string>; failures: string[] }

async function paintImages(browser: Browser): Promise<string[]> {
  const page = await browser.newPage({ viewport: { width: 640, height: 420 } });
  const out: string[] = [];
  for (const hue of [10, 80, 140, 200, 260, 320]) {
    await page.setContent(`<body style="margin:0;height:420px;background:linear-gradient(135deg,hsl(${hue} 70% 60%),hsl(${hue + 60} 70% 35%))"></body>`);
    out.push((await page.screenshot()).toString("base64"));
  }
  await page.close();
  return out;
}

export async function seed({ request, browser }: { request: APIRequestContext; browser: Browser }): Promise<Seeded> {
  const out: Seeded = { ids: {}, failures: [] };
  async function post(what: string, url: string, data: unknown): Promise<any> {
    try {
      const res = await request.post(url, { data: data as Record<string, unknown> });
      if (res.ok()) return await res.json();
      if (out.failures.length < 40) out.failures.push(`${what}: ${res.status()} ${(await res.text()).slice(0, 160)}`);
    } catch (error) {
      out.failures.push(`${what}: ${String(error).slice(0, 160)}`);
    }
    return undefined;
  }

  for (let i = 0; i < 32; i++) {
    const made = await post("post", `${WS}/posts`, {
      title: title(i), slug: i === 0 ? LONG.toLowerCase().slice(0, 100) : `made-up-post-${i}`, status: i % 3 === 1 ? "published" : "draft",
      bodyJson: doc("Made-up paragraph used only to photograph the editor. ".repeat(6)),
    });
    if (made?.post && i === 2) out.ids.post = made.post.id;
    if (made?.post && i === 0) out.ids.longPost = made.post.id;
  }
  for (let i = 0; i < 32; i++) {
    const made = await post("page", `${WS}/pages`, { title: title(i), slug: i === 0 ? `long-${LONG.toLowerCase().slice(0, 90)}` : `made-up-page-${i}` });
    if (!made?.post) continue;
    if (i === 0) out.ids.longPage = `long-${LONG.toLowerCase().slice(0, 90)}`;
    if (i === 2) out.ids.page = `made-up-page-${i}`;
    if (i < 3) {
      const res = await request.put(`${WS}/pages/${made.post.id}/html`, { data: { html: `<main><h1>${title(i)}</h1><p>A made-up page body.</p><p>${"Lorem ipsum dolor sit amet. ".repeat(20)}</p></main>` } });
      if (!res.ok()) out.failures.push(`page html: ${res.status()}`);
    }
  }
  const images = await paintImages(browser);
  for (let i = 0; i < 32; i++) {
    const name = i === 0 ? LONG : `made-up-image-${i}`;
    await post("media", `${WS}/media`, { filename: `${name}.png`, contentType: "image/png", alt: name, dataBase64: images[i % images.length] });
  }
  await post("content type", `${API}/content-types`, { key: "made_up_recipes", label: "Made-up recipes", fields: [
    { name: "summary", kind: "text", required: false, queryable: false },
    { name: "servings", kind: "integer", required: false, queryable: true },
  ] });
  await post("content type long", `${API}/content-types`, { key: "made_up_long", label: LONG, fields: [{ name: "summary", kind: "text", required: false, queryable: false }] });
  for (let i = 0; i < 32; i++) {
    const made = await post("entry", `${API}/entries`, { type: "made_up_recipes", slug: `made-up-entry-${i}`, title: title(i), fieldsJson: { ext: { site: { summary: "A made-up summary" } } } });
    if (made?.entry && i === 2) out.ids.entry = made.entry.id;
  }
  for (let i = 0; i < 6; i++) {
    const labels = ["Home", "About", "Recipes", "Contact", LONG];
    const made = await post("menu", `${WS}/menus`, { title: i === 0 ? LONG : `Made-up menu ${i}`, slug: `made-up-menu-${i}`, items: labels.map((label, n) => ({ id: `i${n}`, label, target: { kind: "url", href: `https://example.test/${n}` } })) });
    if (made?.menu && i === 1) out.ids.menu = made.menu.id;
  }
  for (let i = 0; i < 32; i++) {
    const made = await post("widget", `${WS}/widgets`, { widgetType: "text", title: title(i), slug: `made-up-widget-${i}`, config: { body: "A made-up widget body" } });
    if (made?.widget && i === 1) out.ids.widget = made.widget.id;
  }
  await post("region", `${WS}/widgets/regions`, { regionKey: "made-up-sidebar" });
  for (let i = 0; i < 6; i++) {
    const made = await post("form", `${WS}/forms`, { name: i === 0 ? LONG : `Made-up form ${i}`, slug: `made-up-form-${i}`, fields: [
      { id: "email", label: "Email", type: "email", required: true },
      { id: "message", label: "Message", type: "textarea", required: false, maxLength: 1000 },
    ], notify: { enabled: false, recipients: [] } });
    if (made?.data && i === 1) out.ids.form = made.data.id;
  }
  for (let i = 0; i < 3; i++) {
    await post("submission", `/forms/made-up-form-1/submit`, { email: `visitor${i}@example.test`, message: i === 0 ? LONG : "A made-up message" });
  }
  for (const username of ["made-up-editor", "made-up-writer", LONG.toLowerCase().slice(0, 60), "made-up-reviewer"]) {
    await post("user", `${WS}/users`, { username, password: "made-up-password-1" });
  }
  const taxonomies = await request.get(`${API}/taxonomy`).then((r) => r.json()).catch(() => undefined);
  const list: Array<{ id?: string; taxonomy?: { id: string } }> = (Object.values(taxonomies ?? {}).find(Array.isArray) as never) ?? [];
  for (const [n, item] of list.slice(0, 2).entries()) {
    const id = item.id ?? item.taxonomy?.id;
    for (let i = 0; i < (n === 0 ? 32 : 6); i++) await post("term", `${API}/taxonomy/${id}/terms`, { name: i === 0 ? LONG : `${WORDS[i % 10]} ${i}` });
  }
  for (let i = 0; i < 6; i++) await post("redirect", `${WS}/redirects`, { fromPattern: i === 0 ? `/${LONG}` : `/old-${i}`, toTarget: `/new-${i}`, statusCode: 301, matchType: "exact" });
  const trashable = await request.get(`${WS}/widgets`).then((r) => r.json()).catch(() => undefined);
  for (const widget of ((trashable?.widgets ?? []) as Array<{ id: string; slug: string }>).filter((w) => /widget-(2[0-9])$/.test(w.slug))) {
    await post("trash", `${WS}/trash/items`, { type: "widget", id: widget.id });
  }
  return out;
}
