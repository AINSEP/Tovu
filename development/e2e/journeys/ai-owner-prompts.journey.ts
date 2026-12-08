import path from "node:path";
import type { APIRequestContext, APIResponse, Page } from "@playwright/test";
import { expect, test, TINY_PNG, PUBLIC_URL, WS_API, uniqSlug } from "./_fixtures.js";
import { startFakeModelServer, toolResultsIn, type FakeTurn } from "../harness/fake-model-server.js";
import { createAdminChatDriver } from "../support/admin-chat-driver.js";
import { configureScriptedByok, requestApi } from "../support/release-0113-fixtures.js";
import { recordToolOutcome } from "../../test-support/record-tool-outcome.js";

type Args = Record<string, unknown>;
type Output = { post?: { id: string; version: number }; meta?: { title: string; version: number }; data?: Output; output?: Output; result?: Output };
type Step = { id: string; input: Args | ((previous: Output) => Args); confirm?: RegExp };

function readToolOutput(content: string): Output {
  const reply = JSON.parse(content) as Output & { status?: string; error?: unknown };
  if (reply.error || (reply.status && ["failed", "denied", "confirmation-denied", "timed-out"].includes(reply.status))) {
    throw new Error(`Tool did not complete: ${String(reply.error ?? reply.status)}`);
  }
  return reply.output ?? reply.result ?? reply.data ?? reply;
}

/** Only the provider is scripted. The tool gateway, optional confirmation, and writes are real. */
async function ask({ page, request, prompt, steps }: { page: Page; request: APIRequestContext; prompt: string; steps: Step[] }): Promise<Output[]> {
  const fake = await startFakeModelServer("anthropic", { models: ["claude-journey-fake"] });
  let restore: (() => Promise<void>) | undefined;
  try {
    restore = await configureScriptedByok({ api: requestApi({ request }), fake });
    const outputs: Output[] = [];
    let problem: string | undefined;
    const turn = (index: number, previous: Output): FakeTurn => {
      const step = steps[index];
      if (!step) return { text: "I’ve finished the requested changes." };
      const input = typeof step.input === "function" ? step.input(previous) : step.input;
      return { toolCalls: [{ id: `toolu_owner_${index}`, name: "execute_delegated_tool", input: { toolId: step.id, input } }] };
    };
    fake.enqueue(turn(0, {}), ...steps.map((step, index) => (request: Parameters<typeof toolResultsIn>[1]): FakeTurn => {
      try {
        const found = toolResultsIn("anthropic", request).find(result => result.toolUseId === `toolu_owner_${index}`);
        if (!found || found.isError) throw new Error(found?.content ?? "No correlated tool result came back from Tovu");
        const output = readToolOutput(found.content);
        outputs.push(output);
        return turn(index + 1, output);
      } catch (error) {
        problem = `${step.id} — ${String(error)}`;
        return { text: "I could not finish this step." };
      }
    }));
    const chat = createAdminChatDriver({ page }, { answerTimeoutMs: 45_000 });
    await chat.open({ navigate: true });
    await chat.newConversation();
    await chat.send({ text: prompt });
    for (const [index, step] of steps.entries()) {
      if (!step.confirm) continue;
      await expect.poll(async () => {
        if (problem || outputs.length > index) return true;
        for (const iframe of await chat.ui.root.locator('[data-mcpui-host] iframe').all()) {
          const button = iframe.contentFrame().getByRole("button", { name: step.confirm });
          if (await button.count() === 1 && await button.isVisible() && await button.isEnabled()) {
            await button.click({ timeout: 2_000 });
            return true;
          }
        }
        return false;
      }, { timeout: 20_000, message: `approval for ${step.id}` }).toBe(true);
    }
    await chat.waitForAnswer({ outcome: "succeeded" });
    expect(problem, "first failed tool, distinct from fixture/browser setup").toBeUndefined();
    expect(outputs, "all scripted tools returned a correlated result").toHaveLength(steps.length);
    expect(fake.remainingTurns()).toBe(0);
    return outputs;
  } finally {
    try { await restore?.(); } finally { await fake.close(); }
  }
}

async function json(response: APIResponse): Promise<Record<string, any>> {
  expect(response.ok(), `${response.status()} ${response.url()} ${await response.text()}`).toBe(true);
  return response.json();
}

async function image(request: APIRequestContext, title: string): Promise<string> {
  const body = await json(await request.post(`${WS_API}/media`, { data: { filename: `${title}.png`, contentType: "image/png", dataBase64: TINY_PNG.toString("base64") } }));
  const id = body.data?.id ?? body.asset?.id ?? body.media?.id;
  expect(typeof id, "synthetic media fixture created").toBe("string");
  return id as string;
}

function previousPost(previous: Output): { id: string; version: number } {
  if (!previous.post?.id) throw new Error("create tool did not return the new content ID");
  return previous.post;
}

test.skip(process.env.TOVU_AI_JOURNEYS !== "1", "requires the isolated offline AI workflow profile");

const confirmWrite = /^(?:Confirm|Publish|Save|Apply|Proceed|Yes|Allow)(?:\b.*)?$/i;

test("owner publishes a new page with the selected hero image", async ({ page, request }) => {
  const slug = uniqSlug("summer-open-house");
  const mediaId = await image(request, `${slug}-hero`);
  const [created] = await ask({ page, request, prompt: `Create a page called ${slug} for our summer open house, use ${slug}-hero as the lead image and publish it on this site.`, steps: [
    { id: "content_post_create", input: { kind: "page", slug, title: slug, status: "draft" } },
    { id: "content_post_update", input: previous => ({ id: previousPost(previous).id, expectedVersion: previousPost(previous).version, kind: "page", status: "published", featuredImage: mediaId }), confirm: confirmWrite },
  ] });
  const publicPage = await request.get(`${PUBLIC_URL}/${slug}`);
  expect(publicPage.status()).toBe(200);
  const html = await publicPage.text();
  expect(html).toContain(slug);
  const { post } = await json(await request.get(`${WS_API}/pages/${previousPost(created).id}`));
  expect(post).toMatchObject({ status: "published", featuredMediaId: mediaId });
  recordToolOutcome("content_post_create");
  recordToolOutcome("content_post_update");
});

test("owner renames a media file and uses it in a saved post", async ({ page, request }) => {
  const slug = uniqSlug("staff-news");
  const before = `${slug}-raw`;
  const after = `${slug}-team`;
  const mediaId = await image(request, before);
  const title = `Meet the team ${slug}`;
  const [, created] = await ask({ page, request, prompt: `Rename ${before}.png to ${after}.png and use it as the lead image in a draft post called “${title}”.`, steps: [
    { id: "media_update_metadata", input: { mediaId, title: after } },
    { id: "content_post_create", input: { kind: "post", slug, title, status: "draft", featuredImage: mediaId } },
  ] });
  await page.goto("/admin/media");
  await expect(page.locator(".media-card-title").getByRole("button", { name: `${after}.png`, exact: true })).toBeVisible();
  const { post } = await json(await request.get(`${WS_API}/posts/${previousPost(created).id}`));
  expect(post).toMatchObject({ title, status: "draft", featuredMediaId: mediaId });
  recordToolOutcome("media_update_metadata");
  recordToolOutcome("content_post_create");
});

test("owner changes the published social preview without changing the page title", async ({ page, request }) => {
  const slug = uniqSlug("spring-menu");
  const { post } = await json(await request.post(`${WS_API}/pages`, { data: { title: slug, slug, status: "published" } }));
  const ogTitle = "A first look at our spring menu";
  const ogDescription = "See what’s coming to the table next week.";
  const meta = await json(await request.get(`${WS_API}/seo/entries/${post.id}`));
  const [read] = await ask({ page, request, prompt: `For ${slug}, make the social preview title “${ogTitle}” and description “${ogDescription}”. Keep the page title and public URL as they are.`, steps: [
    { id: "content_read.seo_entry_meta", input: { entryId: post.id } },
    { id: "seo_set_entry_overrides", input: previous => ({ entryId: post.id, expectedVersion: previous.meta?.version, ogTitle, ogDescription }) },
  ] });
  expect(read.meta).toMatchObject({ title: slug, version: meta.data.version });
  const updated = await json(await request.get(`${WS_API}/seo/entries/${post.id}`));
  expect(updated.data).toMatchObject({ title: slug, openGraph: { title: ogTitle, description: ogDescription } });
  await page.goto(`${PUBLIC_URL}/${slug}`);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", ogTitle);
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute("content", ogDescription);
  expect((await json(await request.get(`${WS_API}/pages/${post.id}`))).post.title).toBe(slug);
  recordToolOutcome("content_read.seo_entry_meta");
  recordToolOutcome("seo_set_entry_overrides");
});

test("owner installs, configures, and switches off a local FAQ plugin", async ({ page, request }) => {
  const pluginId = "testimonials-faq";
  const folder = path.resolve(import.meta.dirname, `../../../apps/website/src/features/plugin-runtime/samples/${pluginId}`);
  const slug = uniqSlug("faq-display");
  const html = `<main data-agent-element="faq-section"><div data-embed-config='{"type":"collection","typeKey":"faq","layout":"list","fields":["answer"],"sort":"order"}'></div></main>`;
  const { post } = await json(await request.post(`${WS_API}/pages`, { data: { title: slug, slug } }));
  await ask({ page, request, prompt: `Install the local Testimonials + FAQ plugin from ${folder}, turn it on so you can configure the FAQ list on ${slug} to show answers in order, then leave the plugin switched off.`, steps: [
    { id: "plugins_install", input: { source: { kind: "folder", path: folder } }, confirm: /^(?:Install|Confirm)(?:\b.*)?$/i },
    { id: "plugins_set_enabled", input: { family: "site-runtime", pluginId, enabled: true }, confirm: /^(?:Enable|Confirm|Turn on)(?:\b.*)?$/i },
    { id: "pages_write_html", input: { id: post.id, html, expectedVersion: post.version } },
    { id: "plugins_set_enabled", input: { family: "site-runtime", pluginId, enabled: false }, confirm: /^(?:Disable|Confirm|Turn off)(?:\b.*)?$/i },
  ] });
  const installed = await json(await request.get(`${WS_API}/plugins`));
  expect(installed.plugins.find((plugin: { id: string }) => plugin.id === pluginId)).toMatchObject({ enabled: false });
  const saved = await json(await request.get(`${WS_API}/pages/${post.id}`));
  const configuredHtml = saved.post.bodyHtml;
  expect(configuredHtml).toContain("faq-section");
  expect(configuredHtml).toContain('"fields":["answer"]');
  expect(configuredHtml).toContain('"sort":"order"');
  recordToolOutcome("plugins_install");
  recordToolOutcome("plugins_set_enabled");
  recordToolOutcome("pages_write_html");
});

test("owner fixes a broken form and a real submission succeeds", async ({ page, request }) => {
  const slug = uniqSlug("contact-form");
  const name = "Customer contact";
  const email = { id: "email", label: "Email", type: "email", required: true };
  const message = { id: "message", label: "Message", type: "textarea", required: true, maxLength: 250 };
  const { data: form } = await json(await request.post(`${WS_API}/forms`, { data: { name, slug, fields: [email, { ...message, maxLength: 2 }] } }));
  await json(await request.put(`${WS_API}/forms/${form.id}`, { data: { status: "disabled" } }));
  const { data: before } = await json(await request.get(`${WS_API}/forms/${form.id}`));
  await ask({ page, request, prompt: `Fix ${name}: visitors should be able to write a message of up to 250 characters. Keep email required, and turn the form back on.`, steps: [
    { id: "forms_update_definition", input: { formId: form.id, expectedVersion: before.version, fields: [email, message] } },
    { id: "forms_set_definition_status", input: { formId: form.id, status: "active" }, confirm: /^(?:Enable|Confirm|Turn on)(?:\b.*)?$/i },
  ] });
  const { data: saved } = await json(await request.get(`${WS_API}/forms/${form.id}`));
  expect(saved.status).toBe("active");
  expect(saved.fields).toEqual(expect.arrayContaining([expect.objectContaining(email), expect.objectContaining(message)]));
  const data = { email: "visitor@example.test", message: "Please send me the opening hours." };
  const result = await request.post(`${PUBLIC_URL}/forms/${slug}/submit`, { data, headers: { accept: "application/json" } });
  expect(result.status(), await result.text()).toBe(201);
  const submitted = await json(await request.get(`${WS_API}/forms/${form.id}/submissions`));
  expect(submitted.data).toEqual(expect.arrayContaining([expect.objectContaining({ data })]));
  recordToolOutcome("forms_update_definition");
  recordToolOutcome("forms_set_definition_status");
});
