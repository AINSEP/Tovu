import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import express from "express";

import { runExportCommand, type RunExportCommandOptional } from "../../commands/export.js";
import { createRouteDeps } from "#src/server/runtime/composition/app";

type Boot = Awaited<ReturnType<NonNullable<RunExportCommandOptional["bootSiteDir"]>>>;

const PAGE = '<!doctype html><html><head></head><body><a href="/about">About</a><a href="/signin">Sign in</a>'
  + '<form method="post" action="/forms/contact/submit"><button>Send</button></form>'
  + '<form method="post" action="/api/site/comments"><button>Comment</button></form></body></html>';

async function exportFixture({ t, html }: { t: TestContext; html: string }, _optional = {}) {
  const out = await mkdtemp(path.join(tmpdir(), "tovu-export-forms-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  const deps = createRouteDeps();
  deps.createSiteApp = () => {
    const app = express();
    app.use((req, res) => {
      res.statusCode = req.url.includes("tovu-export-404-check") ? 404 : 200;
      res.setHeader("content-type", "text/html");
      res.end(html);
    });
    return app;
  };
  const errors: string[] = [];
  t.mock.method(process.stdout, "write", () => true);
  t.mock.method(process.stderr, "write", (chunk: string) => { errors.push(String(chunk)); return true; });
  try {
    await runExportCommand({ dir: "/tmp/site", out, clean: true }, {
      registerPluginSdkResolver: () => {},
      bootSiteDir: async () => ({ workspaceId: deps.workspaceId }) as Boot,
      createSiteRouteDeps: async () => deps,
      reconcileInterruptedMigrationOnBoot: async () => ({ blocked: false }),
      closeSiteDirBoot: async () => {},
    });
  } finally { t.mock.restoreAll(); }
  return { out, errors };
}

test("tovu export disables forms that need a server and warns about each page", async t => {
  const { out, errors } = await exportFixture({ t, html: PAGE });
  const html = await readFile(path.join(out, "about/index.html"), "utf8");
  assert.doesNotMatch(html, /\baction=|method="post"/);
  assert.ok(errors.some(line => line.includes("dropped action on /about: /forms/contact/submit (needs-server)")), "The export reports the form action it dropped");
  const warnings = errors.join("");
  assert.match(warnings, /dropped action on \/about: \/api\/site\/comments \(needs-server\)\. This route will not work on a static host\./);
  assert.match(warnings, /dropped action on \/about: \/forms\/contact\/submit \(needs-server\)\. This route will not work on a static host\./);
  assert.match(warnings, /dropped href on \/about: \/signin \(needs-server\)\. This route will not work on a static host\./);
});

test("tovu export names server routes even when their page references fall outside the sample", async t => {
  const forms = Array.from({ length: 201 }, (_, index) =>
    `<form action="/forms/fixture-${index}/submit" method="post"><button>Send</button></form>`).join("");
  const { errors } = await exportFixture({ t, html: PAGE.replace("</body>", `${forms}<button data-site-search-open hidden>Search</button></body>`) });
  const warnings = errors.join("");
  assert.match(warnings, /showing 200 of \d+ dropped references/);
  assert.doesNotMatch(warnings, /dropped data-site-search-open/);
  assert.match(warnings, /These routes need a server and are disabled in this export\. .*\/api\/search/);
});
