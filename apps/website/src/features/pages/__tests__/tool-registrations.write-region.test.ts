import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { pagesToolHost } from "#src/features/pages/__tests__/pages-tool-host.fixture";
import { restoredEntryRefs } from "@jini-ai/cms/pages/html-inverse";
import { warnUnindexedEntryRef } from "#src/contracts/core/entry-refs/unindexed-ref-warning";
import { pageHtmlChangeTestDeps } from "./page-html-change-test-deps.js";
import { pageToolInputWithBasis } from "./page-tool-input.js";
import { executeRegisteredTool } from "../../../assistant/__tests__/fixtures/execute-registered-tool.js";
import { withBatchInput, type BatchResult } from "@jini-ai/core";
import assert from "node:assert/strict";
import test from "node:test";
import { createPost } from "@jini-ai/cms/posts/post-create";
import { InMemoryPostRepo } from "../../post/index.js";
import { InMemoryPagesHtmlDocumentStore } from "@jini-ai/cms/pages/html-document-store.memory";
import { ToolInputError } from "@jini-ai/core";
import { buildPagesRegistrations } from "@jini-ai/cms/pages/tool-registrations";

/**
 * @file `pages_write_region` — editing ONE section of a page without rewriting the other 42KB — and
 * the optimistic-concurrency basis both page writers were missing.
 *
 * Three separate defects are certified here, and they are not independent:
 *
 * 1. **No region writer existed.** `PAGE_HTML_CONTRACT` has mandated
 *    `data-agent-element="<handle>" data-agent-role="region"` on every top-level section since
 *    SPEC-047, and `pages_read_html`'s description already promises to hand back "the list of
 *    editable region handles currently present" — but no tool could address one. Every edit was a
 *    full-body rewrite, which on the live landing pages (~42KB each) means re-emitting 42KB to
 *    change a headline, with the rest of the page at risk on every turn.
 *
 * 2. **`pages_write_html` had no `expectedVersion` at all** while `content_post_update` has taken
 *    one since 2026-09-06. That is survivable for a full rewrite (a rewrite is a deliberate
 *    "replace everything" act). It is NOT survivable for a region writer: two region edits to two
 *    DIFFERENT regions of the same page are exactly the interleaving that reads as success and
 *    silently drops one of them, because neither writer's markup mentions the other's region.
 *
 * 3. **Nothing enforced the tagging.** Both live landing pages (`landing-sample-xai-2`,
 *    `landing-sample-xai-3`) contain zero `data-agent-element` attributes across ~42KB — the model
 *    is handed the contract on every call and ignores it, and the only feedback was an advisory
 *    `warning` on a `written: true` result, which is not feedback.
 */

const clock = { nowMs: () => Date.parse("2026-09-09T00:00:00.000Z") };
const WS = "ws-region";

function harness(afterRead?: (repo: InMemoryPostRepo) => Promise<void>) {
  const repo = new InMemoryPostRepo({}, { initialRows: [] });
  const registrations = buildPagesRegistrations({ deps: {
    workspaceId: WS,
    authorize: async () => ({ allowed: true, reason: "matched" }),
    postRepo: repo,
    ...pageHtmlChangeTestDeps(),
    pagesHtmlStore: (scope) => {
      const store = new InMemoryPagesHtmlDocumentStore({ scope, deps: { repo, clock, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: (required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...required, report: warnUnindexedEntryRef })} });
      if (afterRead) {
        const read = store.read.bind(store);
        store.read = async () => {
          const html = await read();
          await afterRead(repo);
          return html;
        };
      }
      return store;
    },
  }, host: pagesToolHost });
  const byName = new Map(registrations.map((entry) => [entry.descriptor.id, entry]));
  // A fresh execution id per spread call, as the real executor gives each tool call its own.
  const ctx = { principal: { id: "admin-1", kind: "user" }, signal: new AbortController().signal, get executionId() { return crypto.randomUUID(); } };

  async function call(name: string, input: Record<string, unknown>) {
    const entry = byName.get(name);
    assert.ok(entry, `tool '${name}' is not registered`);
    // Direct-handler regressions apply only the domain alias hook; scalar validation stays visible.
    const normalized = entry.normalizeInput ? await entry.normalizeInput({ input }) : { input };
    return entry.handler({ ...ctx, input: await pageToolInputWithBasis({ toolId: name, input: normalized.input, repo, workspaceId: WS }) } as never);
  }

  return { repo, byName, call };
}

async function seedPage(repo: InMemoryPostRepo, id: string) {
  await createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, repo, clock }, input: { workspaceId: WS, id, title: "Landing", kind: "page" } });
}

/** A three-region page in the shape the contract asks for, with a `<style>` block after it — the
 *  real skeleton's own shape, so "everything outside the target region is byte-identical" is being
 *  asserted against markup that has content on BOTH sides of the target. */
const THREE_REGIONS =
  `<section data-agent-element="page-hero" data-agent-role="region" class="page-hero"><h1>Old headline</h1></section>\n` +
  `<section data-agent-element="page-body" data-agent-role="region" class="page-body"><p>Body copy.</p></section>\n` +
  `<section data-agent-element="page-cta" data-agent-role="region" class="page-cta"><a href="/contact">Talk</a></section>\n` +
  `<style>\n  .page-hero { padding: 4rem 1.5rem; }\n</style>\n`;

async function seedThreeRegionPage(call: (n: string, i: Record<string, unknown>) => Promise<unknown>, repo: InMemoryPostRepo, id: string) {
  await seedPage(repo, id);
  await call("pages_write_html", { id, html: THREE_REGIONS });
}

test("pages_write_region is registered and publishes an input schema", () => {
  const { byName } = harness();
  assert.deepEqual([...byName.keys()].sort(), ["pages_move_region", "pages_read_html", "pages_write_region", "pages_write_html"].sort());
  assert.ok(byName.get("pages_write_region")?.descriptor.inputSchema, "pages_write_region must publish an input schema");
});

test("pages_write_region replaces ONLY the addressed region — every other byte of the document survives", async () => {
  const { repo, call } = harness();
  await seedThreeRegionPage(call, repo, "page-1");

  const result = (await call("pages_write_region", {
    id: "page-1",
    handle: "page-hero",
    html: "<h1>New headline</h1><p>And a subhead.</p>",
  })) as { written: boolean; regions: string[] };

  assert.equal(result.written, true);

  const saved = await repo.findById({ workspaceId: WS, id: "page-1" });
  assert.equal(
    saved?.bodyHtml,
    `<section data-agent-element="page-hero" data-agent-role="region" class="page-hero"><h1>New headline</h1><p>And a subhead.</p></section>\n` +
      `<section data-agent-element="page-body" data-agent-role="region" class="page-body"><p>Body copy.</p></section>\n` +
      `<section data-agent-element="page-cta" data-agent-role="region" class="page-cta"><a href="/contact">Talk</a></section>\n` +
      `<style>\n  .page-hero { padding: 4rem 1.5rem; }\n</style>\n`
  );
  assert.deepEqual(result.regions, ["page-hero", "page-body", "page-cta"]);
});

test("pages_write_region keeps the region's own tag and attributes — the handle cannot be destroyed by the write that targets it", async () => {
  const { repo, call } = harness();
  await seedThreeRegionPage(call, repo, "page-1");

  await call("pages_write_region", { id: "page-1", handle: "page-cta", html: "<p>Different call to action.</p>" });

  const saved = await repo.findById({ workspaceId: WS, id: "page-1" });
  assert.match(saved?.bodyHtml ?? "", /<section data-agent-element="page-cta" data-agent-role="region" class="page-cta"><p>Different call to action\.<\/p><\/section>/);
});

test("a handle that is not in the document is refused, and the refusal names the handles that ARE", async () => {
  const { repo, call } = harness();
  await seedThreeRegionPage(call, repo, "page-1");

  await assert.rejects(
    () => call("pages_write_region", { id: "page-1", handle: "page-pricing", html: "<p>x</p>" }),
    (err: Error) => {
      assert.match(err.message, /page-pricing/);
      assert.match(err.message, /page-hero/);
      assert.match(err.message, /page-body/);
      assert.match(err.message, /page-cta/);
      return true;
    }
  );
});

test("a handle carried by two elements is refused rather than guessed — an address that resolves to two places is not an address", async () => {
  const { repo, call } = harness();
  // Seeded around the tools: pages_write_html itself now refuses to create this document.
  await seedHtmlBypassingTools(
    repo,
    "page-1",
    `<section data-agent-element="dup" data-agent-role="region"><p>first</p></section>` +
      `<section data-agent-element="dup" data-agent-role="region"><p>second</p></section>`
  );

  const before = await repo.findById({ workspaceId: WS, id: "page-1" });
  await assert.rejects(
    () => call("pages_write_region", { id: "page-1", handle: "dup", html: "<p>x</p>" }),
    {
      message: "Nothing was written: 2 elements in page 'page-1' carry data-agent-element=\"dup\", so that handle " +
        "is not an address — a write to it could land in either one. Fix the duplicate with pages_write_html (give each " +
        "section its own handle), then edit the region you meant.",
    }
  );
  assert.deepEqual(await repo.findById({ workspaceId: WS, id: "page-1" }), before);
});

test("a region containing a nested same-tag element is replaced whole — the splice does not stop at the first inner </section>", async () => {
  const { repo, call } = harness();
  await seedPage(repo, "page-1");
  await call("pages_write_html", {
    id: "page-1",
    html:
      `<section data-agent-element="outer" data-agent-role="region"><section class="inner"><p>nested</p></section><p>tail</p></section>` +
      `<section data-agent-element="after" data-agent-role="region"><p>after</p></section>`,
  });

  await call("pages_write_region", { id: "page-1", handle: "outer", html: "<p>replaced</p>" });

  const saved = await repo.findById({ workspaceId: WS, id: "page-1" });
  assert.equal(
    saved?.bodyHtml,
    `<section data-agent-element="outer" data-agent-role="region"><p>replaced</p></section>` +
      `<section data-agent-element="after" data-agent-role="region"><p>after</p></section>`
  );
});

test("writing an OUTER region that contains an addressable nested region removes the nested handle — the tool's own 'check the surviving handles' promise, confirmed at the handler level", async () => {
  const { repo, call } = harness();
  await seedPage(repo, "page-1");
  await call("pages_write_html", {
    id: "page-1",
    html: `<section data-agent-element="outer" data-agent-role="region"><div data-agent-element="inner" data-agent-role="region"><p>x</p></div></section>`,
  });

  const result = (await call("pages_write_region", {
    id: "page-1",
    handle: "outer",
    html: "<p>flattened</p>",
  })) as { written: boolean; regions: string[] };

  assert.equal(result.written, true);
  assert.deepEqual(result.regions, ["outer"], "the nested 'inner' handle must be reported gone, not silently still 'present' on a stale list");

  const saved = await repo.findById({ workspaceId: WS, id: "page-1" });
  assert.equal(saved?.bodyHtml, `<section data-agent-element="outer" data-agent-role="region"><p>flattened</p></section>`);

  await assert.rejects(
    () => call("pages_write_region", { id: "page-1", handle: "inner", html: "<p>x</p>" }),
    /has no region with data-agent-element="inner"/,
    "targeting the now-destroyed nested handle must be refused as absent, never resolve to something else"
  );
});

test("pages_write_region rejects a stale expectedVersion and writes NOTHING — two region edits cannot silently clobber each other", async () => {
  const { repo, call } = harness();
  await seedThreeRegionPage(call, repo, "page-1");

  const read = (await call("pages_read_html", { id: "page-1" })) as { version: number };
  assert.equal(typeof read.version, "number");

  // A second editor lands in between, touching a DIFFERENT region — the interleaving that reads as
  // success on both sides and silently drops one edit.
  await call("pages_write_region", { id: "page-1", handle: "page-body", html: "<p>Someone else's edit.</p>" });

  await assert.rejects(
    () => call("pages_write_region", { id: "page-1", handle: "page-hero", html: "<h1>Stale.</h1>", expectedVersion: read.version }),
    /VERSION_CONFLICT/
  );

  const saved = await repo.findById({ workspaceId: WS, id: "page-1" });
  assert.match(saved?.bodyHtml ?? "", /Someone else's edit\./, "the other editor's write must survive");
  assert.doesNotMatch(saved?.bodyHtml ?? "", /Stale\./, "the stale write must not have landed");
});

test("pages_write_html rejects a stale expectedVersion and writes NOTHING", async () => {
  const { repo, call } = harness();
  await seedThreeRegionPage(call, repo, "page-1");

  const read = (await call("pages_read_html", { id: "page-1" })) as { version: number };
  assert.equal(typeof read.version, "number", "pages_read_html must hand back the basis a writer can state");

  // Interleaved through the OTHER writer on purpose, so this test fails for its own reason even
  // while `pages_write_region` does not exist yet.
  await call("pages_write_html", {
    id: "page-1",
    html: `<section data-agent-element="page-hero" data-agent-role="region"><h1>Someone else's edit.</h1></section>`,
  });

  await assert.rejects(
    () =>
      call("pages_write_html", {
        id: "page-1",
        html: `<section data-agent-element="page-hero" data-agent-role="region"><h1>Stale rewrite.</h1></section>`,
        expectedVersion: read.version,
      }),
    /VERSION_CONFLICT/
  );

  const saved = await repo.findById({ workspaceId: WS, id: "page-1" });
  assert.match(saved?.bodyHtml ?? "", /Someone else's edit\./);
  assert.doesNotMatch(saved?.bodyHtml ?? "", /Stale rewrite\./);
});

test("a malformed expectedVersion is rejected on both writers rather than coerced to 'no basis sent'", async () => {
  const { repo, call } = harness();
  await seedThreeRegionPage(call, repo, "page-1");

  await assert.rejects(
    () => call("pages_write_html", { id: "page-1", html: THREE_REGIONS, expectedVersion: 3.5 }),
    /non-negative integer/
  );
  await assert.rejects(
    () => call("pages_write_region", { id: "page-1", handle: "page-hero", html: "<h1>x</h1>", expectedVersion: "3" }),
    /non-negative integer/
  );
});

test("pages_write_html REFUSES untagged top-level markup instead of warning about it after the fact", async () => {
  const { repo, call } = harness();
  await seedPage(repo, "page-1");

  await assert.rejects(
    () => call("pages_write_html", { id: "page-1", html: "<h1>Untagged</h1><p>No handles anywhere.</p>" }),
    /data-agent-element/
  );

  const saved = await repo.findById({ workspaceId: WS, id: "page-1" });
  assert.equal(saved?.bodyHtml ?? null, null, "a refused write must not have converted or written the row");
});

test("the untagged-markup refusal suggests a handle derived from the section's own heading, never a positional one", async () => {
  const { repo, call } = harness();
  await seedPage(repo, "page-1");

  await assert.rejects(
    () =>
      call("pages_write_html", {
        id: "page-1",
        html: `<section data-agent-element="hero" data-agent-role="region"><h1>Hi</h1></section><section><h2>Our Pricing</h2></section>`,
      }),
    (err: Error) => {
      assert.match(err.message, /our-pricing/, `expected a heading-derived handle suggestion; got: ${err.message}`);
      assert.doesNotMatch(err.message, /section-\d/, "a positional handle churns between turns and must never be suggested");
      return true;
    }
  );
});

test("a <style> block at top level needs no handle — the tagging rule is about sections, not about every node", async () => {
  const { repo, call } = harness();
  await seedPage(repo, "page-1");

  const result = (await call("pages_write_html", {
    id: "page-1",
    html: `<section data-agent-element="hero" data-agent-role="region"><h1>Hi</h1></section>\n<style>.x{color:red}</style>`,
  })) as { written: boolean };

  assert.equal(result.written, true);
});

/**
 * Found by adversarial testing, 2026-09-09 (fixed 2026-09-28): a region's own tool description
 * promises "A handle that... two elements both carry, is REJECTED rather than guessed at" — but that
 * check used to run only against the HANDLE the caller is targeting. Nothing validated the FRAGMENT
 * being written in: if it happened to contain `data-agent-element="<some other handle already in the
 * document>"`, the write succeeded and the document then carried that handle twice — silently
 * breaking the addressability of a region the model never touched and, on a 42KB page it cannot see,
 * had no way to notice. `handlesMadeAmbiguous` now refuses such a write before it reaches the store.
 *
 * `pages_write_html`'s full-rewrite path had the identical gap; it applies the same rule (see the
 * full-write tests below).
 */
test("writing a region fragment that reuses an UNRELATED handle already in the document is refused, naming that handle", async () => {
  const { repo, call } = harness();
  await seedPage(repo, "page-1");
  await call("pages_write_html", {
    id: "page-1",
    html:
      `<section data-agent-element="hero" data-agent-role="region"><h1>Hi</h1></section>` +
      `<section data-agent-element="cta" data-agent-role="region"><p>Talk to us</p></section>`,
  });

  // The model is only editing "hero" — it has no reason to think about "cta" at all.
  const result = (await call("pages_write_region", {
    id: "page-1",
    handle: "hero",
    html: `<div data-agent-element="cta">accidentally reuses an unrelated handle</div>`,
  })) as { written: boolean; reason?: string };

  // Refused, exactly like locateRegion refuses a target handle that already
  // resolves ambiguously — the tool's own description makes no distinction between "the handle you
  // asked for is ambiguous" and "your write just MADE some other handle ambiguous."
  assert.equal(result.written, false, "a write that introduces a duplicate handle elsewhere in the document must be refused, not silently accepted");
  assert.match(result.reason ?? "", /data-agent-element="cta"/, `the refusal must name the reused handle; got: ${result.reason}`);

  const saved = await repo.findById({ workspaceId: WS, id: "page-1" });
  assert.doesNotMatch(
    saved?.bodyHtml ?? "",
    /data-agent-element="cta"[\s\S]*data-agent-element="cta"/,
    "the stored document must never end up with a handle carried by two elements as a side effect of an unrelated region write"
  );
});

/** Markup where "card" is already on two elements — legacy hand-written HTML that no tool may create any more. */
const LEGACY_DUPLICATE =
  `<section data-agent-element="hero" data-agent-role="region"><h1>Hi</h1></section>` +
  `<section data-agent-element="cards" data-agent-role="region"><div data-agent-element="card">a</div><div data-agent-element="card">b</div></section>`;

/** Creates page `id` holding `html` straight through the store, bypassing the tools' duplicate-handle check. */
async function seedHtmlBypassingTools(repo: InMemoryPostRepo, id: string, html: string) {
  await seedPage(repo, id);
  const store = new InMemoryPagesHtmlDocumentStore({ scope: { workspaceId: WS, postId: id, actorId: "seed" }, deps: { repo, clock, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: (required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...required, report: warnUnindexedEntryRef })} });
  await store.ensureHtmlFormat({ seedHtml: html });
  await store.read();
  await store.write({ html });
}

test("a page that already carries a duplicate handle stays editable in its other regions — only a write that ADDS ambiguity is refused", async () => {
  const { repo, call } = harness();
  await seedHtmlBypassingTools(repo, "page-1", LEGACY_DUPLICATE);

  const unrelated = (await call("pages_write_region", { id: "page-1", handle: "hero", html: "<h1>Hello</h1>" })) as { written: boolean };
  assert.equal(unrelated.written, true, "an edit that introduces no new ambiguity must not be blocked by a pre-existing one");

  const worse = (await call("pages_write_region", {
    id: "page-1",
    handle: "hero",
    html: `<div data-agent-element="card">c</div>`,
  })) as { written: boolean; reason?: string };
  assert.equal(worse.written, false, "adding a third carrier of an already-ambiguous handle makes it worse and must be refused");
});

test("pages_write_html refuses a full rewrite that puts one handle on two elements, and leaves the stored page untouched", async () => {
  const { repo, call } = harness();
  await seedThreeRegionPage(call, repo, "page-1");
  const before = (await repo.findById({ workspaceId: WS, id: "page-1" }))?.bodyHtml;

  const result = (await call("pages_write_html", {
    id: "page-1",
    html:
      `<section data-agent-element="page-hero" data-agent-role="region"><h1>New</h1></section>` +
      `<section data-agent-element="page-hero" data-agent-role="region"><p>Oops, same handle</p></section>`,
  })) as { written: boolean; reason?: string };

  assert.equal(result.written, false, "a full rewrite that creates a duplicate handle must be refused");
  assert.match(result.reason ?? "", /data-agent-element="page-hero"/, `the refusal must name the duplicated handle; got: ${result.reason}`);
  assert.equal((await repo.findById({ workspaceId: WS, id: "page-1" }))?.bodyHtml, before, "nothing may be written");
});

test("pages_write_html refuses a FIRST write with duplicate handles before converting the row, so the page stays a doc", async () => {
  const { repo, call } = harness();
  await seedPage(repo, "page-1");

  const result = (await call("pages_write_html", {
    id: "page-1",
    html:
      `<section data-agent-element="hero" data-agent-role="region"><h1>A</h1></section>` +
      `<section data-agent-element="hero" data-agent-role="region"><h1>B</h1></section>`,
  })) as { written: boolean; reason?: string };

  assert.equal(result.written, false, "a brand-new page is compared against an empty document, so any duplicate is new");
  const row = await repo.findById({ workspaceId: WS, id: "page-1" });
  assert.equal(row?.bodyFormat, "doc", "the refusal must come before ensureHtmlFormat's one-way conversion");
  assert.equal(row?.bodyHtml ?? null, null, "no markup may have been persisted");
});

test("pages_write_html still rewrites a legacy page whose existing duplicate it does not make worse", async () => {
  const { repo, call } = harness();
  await seedHtmlBypassingTools(repo, "page-1", LEGACY_DUPLICATE);

  const kept = (await call("pages_write_html", { id: "page-1", html: LEGACY_DUPLICATE.replace("<h1>Hi</h1>", "<h1>Hello</h1>") })) as { written: boolean };
  assert.equal(kept.written, true, "an unchanged pre-existing duplicate must not lock the page against full rewrites");
});

test("pages_write_region reports a store CAS race as an actionable input error and preserves the winner", async () => {
  let winningRow: unknown;
  const { repo, call } = harness(async (repo) => {
    const winner = new InMemoryPagesHtmlDocumentStore({ scope: { workspaceId: WS, postId: "page-race" }, deps: { repo, clock, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: (required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...required, report: warnUnindexedEntryRef })} });
    await winner.read();
    await winner.write({ html: THREE_REGIONS.replace("Body copy.", "Winning edit.") });
    winningRow = await repo.findById({ workspaceId: WS, id: "page-race" });
  });
  await seedHtmlBypassingTools(repo, "page-race", THREE_REGIONS);
  const basis = (await repo.findById({ workspaceId: WS, id: "page-race" }))!.version;
  await assert.rejects(
    call("pages_write_region", { id: "page-race", handle: "page-hero", html: "<h1>loser</h1>", expectedVersion: basis }),
    (err: unknown) => {
      assert.ok(err instanceof ToolInputError);
      assert.match(err.message, /^VERSION_CONFLICT:/);
      assert.match(err.message, /Nothing was written/);
      assert.match(err.message, /Re-read the page with pages_read_html/);
      assert.match(err.message, /reapply.*resend/);
      return true;
    }
  );
  assert.deepEqual(await repo.findById({ workspaceId: WS, id: "page-race" }), winningRow);
});

test("pages_write_region refuses doc, trashed, and missing pages without changing rows", async () => {
  const { repo, call } = harness();
  await seedPage(repo, "doc-page");
  await seedHtmlBypassingTools(repo, "trashed-page", THREE_REGIONS);
  const trashed = (await repo.findById({ workspaceId: WS, id: "trashed-page" }))!;
  await repo.save({ ...trashed, deletedAt: new Date(clock.nowMs()).toISOString() });
  for (const id of ["doc-page", "trashed-page", "missing-page"]) {
    const before = await repo.findById({ workspaceId: WS, id });
    if (id === "trashed-page") {
      await assert.rejects(call("pages_write_region", { id, handle: "page-hero", html: "<p>x</p>" }), /ENTITY_IN_TRASH:.*Restore it from the Trash/);
    } else {
      const result = await call("pages_write_region", { id, handle: "page-hero", html: "<p>x</p>" }) as { written: boolean; reason: string };
      assert.equal(result.written, false);
      assert.match(result.reason, /has no bespoke HTML body/);
      assert.match(result.reason, /pages_write_html first/);
    }
    assert.deepEqual(await repo.findById({ workspaceId: WS, id }), before);
  }
});

test('normalization: real region alias keeps expectedVersion protection; dual targets fail before writing', async () => {
  const { executeRegisteredTool } = await import('../../../assistant/__tests__/fixtures/execute-registered-tool.js');
  const { repo, call, byName } = harness();
  await seedPage(repo, 'mingjie');
  const html = '<section data-agent-element="home-hero" data-agent-role="region"><h1>Before</h1></section>';
  await call('pages_write_html', { id: 'mingjie', html });
  await call('pages_write_region', { id: 'mingjie', handle: 'home-hero', html: '<h1>Version three</h1>' });
  const read = await call('pages_read_html', { id: 'mingjie' }) as { version: number };
  assert.equal(read.version, 3);
  const registration = byName.get('pages_write_region')!;
  const input = { id: 'mingjie', region: 'home-hero', expectedVersion: 3, html: '<h1>Mingjie Zhai</h1>' };
  const result = await executeRegisteredTool({ registration, input });
  assert.equal(result.status, 'completed');
  assert.equal((result.output as { written: boolean }).written, true);
  assert.deepEqual(result.normalizationNotes, ['region→regionId']);
  const current = await call('pages_read_html', { id: 'mingjie' }) as { html: string; version: number };
  assert.match(current.html, /Mingjie Zhai/);
  const ambiguous = await executeRegisteredTool({ registration, input: { ...input, handle: 'other', expectedVersion: current.version } });
  assert.equal(ambiguous.errorKind, 'validation');
  assert.match(ambiguous.error!, /Send only regionId/);
  const stale = await executeRegisteredTool({ registration, input });
  assert.equal(stale.errorKind, 'validation');
  assert.equal((await call('pages_read_html', { id: 'mingjie' }) as { version: number }).version, current.version);
});

test('delegated normalization: region aliases persist; foreign targets in single, shared and per-item inputs make zero writes', async () => {
  const { executeDelegatedRegisteredTool, delegatedText } = await import('../../../assistant/__tests__/fixtures/execute-registered-tool.js');
  const { applyTargetScope, withBatchInput } = await import('@jini-ai/core');
  const { repo, call, byName } = harness();
  await seedThreeRegionPage(call, repo, 'mingjie');
  const [scoped] = applyTargetScope({ registrations: [byName.get('pages_write_region')!],
    isCurrentTarget: ({ target }) => target === 'current',
    resolveTarget: async () => { throw new Error('writes cannot resolve peers'); },
  }, { refuseMessage: 'Writes run only on the active site. Switch with sites_switch_site first.' });
  const registration = withBatchInput({ registration: scoped!, tool: { toolId: 'pages_write_region' } });
  const base = { id: 'mingjie', expectedVersion: (await repo.findById({ workspaceId: WS, id: 'mingjie' }))!.version, region: 'page-hero', html: '<h1>Mingjie Zhai</h1>' };
  const reply = await executeDelegatedRegisteredTool({ registration, input: base });
  // The model gets the JSON result first, then any normalization notes as separate text.
  const resultOf = (sent: typeof reply) => JSON.parse(sent.content.find(block => block.type === 'text')!.text!);
  const visible = resultOf(reply);
  assert.equal(visible.status, 'completed');
  assert.equal(visible.output.written, true);
  assert.match(delegatedText(reply), /region→regionId/);
  assert.match((await call('pages_read_html', { id: 'mingjie' }) as { html: string }).html, /Mingjie Zhai/);
  const before = await repo.findById({ workspaceId: WS, id: 'mingjie' });
  const save = repo.save.bind(repo);
  let writes = 0;
  repo.save = async row => { writes++; return save(row); };
  for (const key of ['site', 'Site', 's_ite', 's-ite']) {
    const input = { ...base, html: '<h1>must not write</h1>' };
    const refused = await executeDelegatedRegisteredTool({ registration, input: { ...input, [key]: 'foreign' } });
    assert.equal(refused.isError, true);
    assert.match(delegatedText(refused), /Writes run only on the active site/);
    for (const batchInput of [
      { [key]: 'foreign', items: [input, input] },
      { items: [{ ...input, [key]: 'foreign' }, { ...input, [key]: 'foreign' }] },
    ]) {
      const batch = await executeDelegatedRegisteredTool({ registration, input: batchInput });
      const output = resultOf(batch).output;
      assert.deepEqual([output.succeeded, output.failed], [0, 2]);
      assert.ok(output.results.every((item: { error: string }) => /Writes run only on the active site/.test(item.error)));
    }
    assert.deepEqual(await repo.findById({ workspaceId: WS, id: 'mingjie' }), before);
    assert.equal(writes, 0);
  }
});

// N3: exercise aliases at the real executor boundary, not by calling handlers with legacy input.
for (const selector of ["regionId", "handle", "region"]) {
  test(`pages_write_region: ${selector} preserves DOM handles, placement and versioning`, async () => {
    const h = harness();
    await seedThreeRegionPage(h.call, h.repo, "landing");
    const before = (await h.repo.findById({ workspaceId: WS, id: "landing" }))!;
    const registration = h.byName.get("pages_write_region")!;
    const input = Object.freeze({ id: "landing", [selector]: "page-hero", html: "<h1>Canonical edit</h1>", expectedVersion: before.version });
    const result = await executeRegisteredTool({ registration, input });
    assert.equal(result.status, "completed", result.error);
    const output = result.output as { written: boolean; handle: string; version: number };
    assert.equal(output.written, true);
    assert.equal(output.handle, "page-hero");
    assert.equal(output.version, before.version + 1);
    if (selector !== "regionId") assert.deepEqual(result.normalizationNotes, [`${selector}→regionId`]);
    const after = (await h.repo.findById({ workspaceId: WS, id: "landing" }))!;
    assert.equal(after.bodyHtml, THREE_REGIONS.replace("<h1>Old headline</h1>", "<h1>Canonical edit</h1>"));
    assert.equal(input[selector], "page-hero");

    const stale = await executeRegisteredTool({ registration, input });
    assert.equal(stale.errorKind, "validation");
    assert.match(stale.error!, /^VERSION_CONFLICT:/);
    assert.deepEqual(await h.repo.findById({ workspaceId: WS, id: "landing" }), after);
  });

  test(`pages_write_region: ${selector} refuses absent and duplicate DOM regions without writes`, async () => {
    const h = harness();
    await seedThreeRegionPage(h.call, h.repo, "landing");
    const store = new InMemoryPagesHtmlDocumentStore({ scope: { workspaceId: WS, postId: "landing" }, deps: { repo: h.repo, clock, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: (required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...required, report: warnUnindexedEntryRef })} });
    await store.read();
    await store.write({ html: THREE_REGIONS + '<section data-agent-element="dup">one</section><section data-agent-element="dup">two</section>' });
    const before = await h.repo.findById({ workspaceId: WS, id: "landing" });
    for (const region of ["absent", "dup"]) {
      const result = await executeRegisteredTool({ registration: h.byName.get("pages_write_region")!,
        input: { id: "landing", expectedVersion: (await h.repo.findById({ workspaceId: WS, id: "landing" }))!.version, [selector]: region, html: "<h1>Canonical edit</h1>" } });
      assert.equal(result.errorKind, "validation");
      assert.match(result.error!, region === "absent" ? /has no region/ : /2 elements/);
      assert.deepEqual(await h.repo.findById({ workspaceId: WS, id: "landing" }), before);
    }
  });

  test(`pages_write_region: ${selector} requires pages.edit_html before opening a store`, async () => {
    const h = harness();
    await seedThreeRegionPage(h.call, h.repo, "landing");
    const before = await h.repo.findById({ workspaceId: WS, id: "landing" });
    const permissions: string[] = [];
    let opened = 0;
    const registration = buildPagesRegistrations({ deps: {
      workspaceId: WS, postRepo: h.repo,
      authorize: async (request) => {
        assert.equal(request.workspaceId, WS);
        assert.equal(request.principalId, "caller");
        permissions.push(request.permission);
        return { allowed: false, reason: "permission denied" };
      },
      ...pageHtmlChangeTestDeps(),
      pagesHtmlStore: (scope) => { opened++; return new InMemoryPagesHtmlDocumentStore({ scope, deps: { repo: h.repo, clock, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: (required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...required, report: warnUnindexedEntryRef })} }); },
    }, host: pagesToolHost }).find((entry) => entry.descriptor.id === "pages_write_region")!;
    const result = await executeRegisteredTool({ registration, input: { id: "landing", expectedVersion: (await h.repo.findById({ workspaceId: WS, id: "landing" }))!.version, [selector]: "page-hero", html: "<h1>Canonical edit</h1>" } });
    assert.equal(result.status, "failed");
    assert.match(result.error!, /PAGES_FORBIDDEN/);
    assert.deepEqual(permissions, ["pages.edit_html"]);
    assert.equal(opened, 0);
    assert.deepEqual(await h.repo.findById({ workspaceId: WS, id: "landing" }), before);
  });
}

test("pages_write_region: only canonical regionId is published; missing or invalid targets cannot write", async () => {
  const h = harness();
  await seedThreeRegionPage(h.call, h.repo, "landing");
  const registration = h.byName.get("pages_write_region")!;
  const schema = registration.descriptor.inputSchema as { required: string[]; properties: Record<string, unknown> };
  assert.ok(schema.required.includes("regionId"));
  assert.ok(Object.hasOwn(schema.properties, "regionId"));
  assert.equal(Object.hasOwn(schema.properties, "handle"), false);
  assert.equal(Object.hasOwn(schema.properties, "region"), false);
  const before = await h.repo.findById({ workspaceId: WS, id: "landing" });
  for (const target of [{}, { regionId: "" }, { regionId: null }, { handle: null }, { region: null }]) {
    const result = await executeRegisteredTool({ registration, input: { id: "landing", expectedVersion: (await h.repo.findById({ workspaceId: WS, id: "landing" }))!.version, ...target, html: "<h1>Canonical edit</h1>" } });
    assert.equal(result.errorKind, "validation");
    assert.match(result.error!, /regionId/);
    assert.deepEqual(await h.repo.findById({ workspaceId: WS, id: "landing" }), before);
  }
});

test("pages_write_region: all coexisting target spellings are rejected, including equal values, before I/O", async () => {
  const h = harness();
  await seedThreeRegionPage(h.call, h.repo, "landing");
  const before = await h.repo.findById({ workspaceId: WS, id: "landing" });
  let opened = 0;
  const registration = buildPagesRegistrations({ deps: {
    workspaceId: WS, postRepo: h.repo, authorize: async () => ({ allowed: true, reason: "matched" }),
    ...pageHtmlChangeTestDeps(),
    pagesHtmlStore: (scope) => { opened++; return new InMemoryPagesHtmlDocumentStore({ scope, deps: { repo: h.repo, clock, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: (required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...required, report: warnUnindexedEntryRef })} }); },
  }, host: pagesToolHost }).find((entry) => entry.descriptor.id === "pages_write_region")!;
  for (const targets of [
    { regionId: "page-hero", handle: "other" }, { regionId: "page-hero", region: "other" },
    { handle: "page-hero", region: "other" }, { regionId: "page-hero", handle: "page-hero" },
    { regionId: "page-hero", region: "page-hero" }, { handle: "page-hero", region: "page-hero" },
    { regionId: "page-hero", handle: "page-hero", region: "page-hero" },
    { regionId: "page-hero", handle: null },
  ]) {
    const result = await executeRegisteredTool({ registration, input: { id: "landing", expectedVersion: (await h.repo.findById({ workspaceId: WS, id: "landing" }))!.version, ...targets, html: "<h1>Canonical edit</h1>" } });
    assert.equal(result.errorKind, "validation");
    assert.match(result.error!, /Send only regionId/);
    assert.equal(opened, 0);
    assert.deepEqual(await h.repo.findById({ workspaceId: WS, id: "landing" }), before);
  }
});

test("pages_write_region: mixed batch keeps valid canonical/legacy items and refuses conflicting aliases", async () => {
  const h = harness();
  await seedThreeRegionPage(h.call, h.repo, "landing");
  const registration = withBatchInput({ registration: h.byName.get("pages_write_region")!, tool: { toolId: "pages_write_region" } });
  const result = await executeRegisteredTool({ registration, input: { id: "landing", expectedVersion: (await h.repo.findById({ workspaceId: WS, id: "landing" }))!.version, items: [
    { regionId: "page-hero", html: "<h1>Canonical edit</h1>" },
    { handle: "page-hero", html: "<h1>Legacy edit</h1>", expectedVersion: (await h.repo.findById({ workspaceId: WS, id: "landing" }))!.version + 1 },
    { region: "page-hero", regionId: "other", html: "<h1>Canonical edit</h1>" },
  ] } });
  const output = result.output as BatchResult;
  assert.equal(output.outcome, "partial_failure");
  assert.deepEqual([output.succeeded, output.failed], [2, 1]);
  assert.equal(output.results[2].ok, false);
  if (!output.results[2].ok) assert.match(output.results[2].error, /Send only regionId/);
  const after = (await h.repo.findById({ workspaceId: WS, id: "landing" }))!;
  assert.equal(after.bodyHtml, THREE_REGIONS.replace("<h1>Old headline</h1>", "<h1>Legacy edit</h1>"));
});
