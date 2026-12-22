import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import express from "express";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { buildDeploymentsRegistrations } from "#src/features/deployments/tool-registrations";

const FORM = '<form method="post" action="/forms/contact/submit"><button>Send</button></form>';
const REFERENCE = { page: "/about", url: "/forms/contact/submit", attribute: "action", reason: "needs-server" };

/** Real composed deps; only the rendered site is a stand-in that serves a page with a server form. */
async function fixture({ t }: { t: TestContext }, _options = {}) {
  const outputDir = await mkdtemp(path.join(tmpdir(), "folder-export-forms-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const deps = createRouteDeps();
  deps.createSiteApp = () => {
    const app = express();
    app.use((req, res) => {
      res.statusCode = req.url.includes("tovu-export-404-check") ? 404 : 200;
      res.setHeader("content-type", "text/html");
      res.end(`<!doctype html><html><head></head><body><a href="/about">About</a>${FORM}</body></html>`);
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
});

test("the assistant's export diagnostic reports the pages whose server forms the folder export disables", async t => {
  const { deps } = await fixture({ t });
  const tool = buildDeploymentsRegistrations({ ...deps, authorize: async () => ({ allowed: true, reason: "test-grant" }) })
    .find(entry => entry.descriptor.id === "deployment_diagnose_static_export")!;
  const result = await tool.handler({ principal: { id: "admin-1", kind: "user" }, signal: new AbortController().signal, input: {} } as never) as { droppedReferences: unknown[] };

  assert.ok(result.droppedReferences.some(entry => JSON.stringify(entry) === JSON.stringify(REFERENCE)));
});
