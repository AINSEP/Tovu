import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import express from "express";
import type { ExportReport } from "@tovu/contracts/export-report";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { buildDeploymentsRegistrations } from "#src/features/deployments/tool-registrations";
import { exportForPublish } from "#src/features/deployments/static-publish/host-warnings";
import { disableServerForms } from "../server-forms.js";

const FORM = '<form method="post" action="/forms/contact/submit"><button>Send</button></form>'
  + '<form method="post" action="/api/site/comments"><button>Comment</button></form>';
const REFERENCE = { page: "/about", url: "/forms/contact/submit", attribute: "action", reason: "needs-server" };

/** Real composed deps; only the rendered site is a stand-in that serves a page with a server form. */
async function fixture({ t }: { t: TestContext }, { links = '' }: { links?: string } = {}) {
  const outputDir = await mkdtemp(path.join(tmpdir(), "folder-export-forms-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const deps = createRouteDeps();
  deps.createSiteApp = () => {
    const app = express();
    app.use((req, res) => {
      res.statusCode = req.url.includes("tovu-export-404-check") ? 404 : 200;
      res.setHeader("content-type", "text/html");
      res.end(`<!doctype html><html><head></head><body><a href="/about">About</a>${links}${FORM}</body></html>`);
    });
    return app;
  };
  return { deps, outputDir };
}

test("the folder export disables server forms in the written page and reports the page", async t => {
  const { deps, outputDir } = await fixture({ t });
  const report = await deps.runExportSite({ routeDeps: deps, outputDir, clean: true });

  const html = await readFile(path.join(outputDir, "about/index.html"), "utf8");
  assert.doesNotMatch(html, /\baction=|method="post"/);
  assert.match(html, /This form needs a server to send messages\./);
  assert.ok(report.droppedReferences.some(entry => JSON.stringify(entry) === JSON.stringify(REFERENCE)));
  assert.ok(report.droppedReferences.some(({ page, url, reason }) =>
    page === "/about" && url === "/api/site/comments" && reason === "needs-server"), "the report names the disabled comment action");
});

test("the assistant's export diagnostic reports the pages whose server forms the folder export disables", async t => {
  const { deps } = await fixture({ t });
  const tool = buildDeploymentsRegistrations({ ...deps, authorize: async () => ({ allowed: true, reason: "test-grant" }) }, { disableServerForms })
    .find(entry => entry.descriptor.id === "deployment_diagnose_static_export")!;
  const result = await tool.handler({ principal: { id: "admin-1", kind: "user" }, signal: new AbortController().signal, input: {} } as never) as { droppedReferences: unknown[] };

  assert.ok(result.droppedReferences.some(entry => JSON.stringify(entry) === JSON.stringify(REFERENCE)));
});

test("the folder export keeps sign-in labels visible and reports each disabled destination once", async t => {
  const { deps, outputDir } = await fixture({ t }, { links: '<a href="/signin">Sign in</a><a href="/signin">Sign in</a>' });
  const report = await deps.runExportSite({ routeDeps: deps, outputDir, clean: true });

  const found = report.droppedReferences.filter(entry => entry.page === "/about" && entry.url === "/signin");
  assert.deepEqual(found, [{ page: "/about", url: "/signin", attribute: "href", reason: "needs-server" }]);
  const html = await readFile(path.join(outputDir, "about/index.html"), "utf8");
  assert.equal([...html.matchAll(/<a aria-disabled="true">Sign in<\/a>/g)].length, 2);
  assert.equal(report.routes.failed.length, 0);
});

test("a folder export under a base path reports and disables its rewritten sign-in link", async t => {
  const { deps, outputDir } = await fixture({ t }, { links: '<a href="/signin?next=/about">Sign in</a>' });
  const report = await deps.runExportSite({ routeDeps: deps, outputDir, clean: true, basePath: "/handbook" });

  assert.ok(report.droppedReferences.some(entry => entry.page === "/about" && entry.url === "/signin"
    && entry.attribute === "href" && entry.reason === "needs-server"), "The folder export reports the dropped sign-in link");
  const html = await readFile(path.join(outputDir, "about/index.html"), "utf8");
  assert.match(html, /<a aria-disabled="true">Sign in<\/a>/);
  assert.doesNotMatch(html, /href="[^"]*\/signin(?:[?"/])/);
});

test("folder and publish outputs disable newsletter links without reporting confirmation query values", async t => {
  const links = '<a href="/newsletter/confirm?fixture=1">Confirm newsletter signup</a>'
    + '<a href="/newsletter/unsubscribe?fixture=2">Unsubscribe</a>'
    + '<a href="https://elsewhere.example.test/newsletter/confirm">External confirmation</a>';
  const { deps, outputDir } = await fixture({ t }, { links });
  const folder = await deps.runExportSite({ routeDeps: deps, outputDir, clean: true, basePath: "/handbook" });
  const html = await readFile(path.join(outputDir, "about/index.html"), "utf8");
  assert.match(html, /<a aria-disabled="true">Confirm newsletter signup<\/a>/);
  assert.match(html, /<a aria-disabled="true">Unsubscribe<\/a>/);
  assert.match(html, /href="https:\/\/elsewhere\.example\.test\/newsletter\/confirm"/);
  assert.deepEqual(folder.droppedReferences.filter(({ page, url }) => page === "/about" && url.startsWith("/newsletter/"))
    .map(({ url }) => url).sort(), ["/newsletter/confirm", "/newsletter/unsubscribe"]);

  const publish = await exportForPublish({ exportSiteBound: () => deps.exportSiteBound({ outputDir, clean: true, basePath: "/handbook" }) })({});
  const published = publish.routes.succeeded.find(page => page.path === "/about")?.data ?? "";
  assert.match(published, /<a aria-disabled="true">Confirm newsletter signup<\/a>/);
  assert.match(publish.consentWarning ?? "", /\/newsletter\/confirm/);
  assert.match(publish.consentWarning ?? "", /\/newsletter\/unsubscribe/);
  assert.doesNotMatch(publish.consentWarning ?? "", /fixture=/);
});

test("folder export reports the full count when disabled form references exceed the sample", async t => {
  const extraForms = Array.from({ length: 201 }, (_, index) =>
    `<form method="post" action="/forms/fixture-${index}/submit"><button>Send</button></form>`).join("");
  const { deps, outputDir } = await fixture({ t }, { links: extraForms });
  const report = await deps.runExportSite({ routeDeps: deps, outputDir, clean: true }) as ExportReport;
  const htmlPages = report.routes.succeeded.filter(({ outputFile }) => outputFile.endsWith(".html"));
  assert.ok(htmlPages.length > 0, "the fixture exports pages containing the forms");
  assert.equal(report.droppedReferences.length, 200, "the report retains the existing sample cap");
  assert.equal(report.droppedReferenceCount, htmlPages.length * 203, "the total includes every disabled form");
});
