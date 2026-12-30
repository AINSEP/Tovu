import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { ExportReport } from "@tovu/contracts/export-report";
import { exportForPublish } from "#src/features/deployments/static-publish/host-warnings";
import { disableServerForms } from "../server-forms.js";

const html = '<a href="/handbook/signin?fixture=1">Sign in</a>'
  + '<a href="/handbook/account/">Account</a>'
  + '<a href="/handbook/reset-password">Reset password</a>'
  + '<a href="https://shop.example.test/account">External account</a>'
  + '<a href="/handbook/about">About</a>'
  + '<form method="get" action="/handbook/about"><button>Find</button>'
  + '<button formaction="/handbook/newsletter/unsubscribe?fixture=2" formmethod="post">Unsubscribe</button></form>'
  + '<form method="get" action="/handbook/newsletter/confirm?fixture=3"><button>Confirm</button></form>'
  + '<form method="post" action="/handbook/forms/contact/submit"><button>Send</button></form>';

function reportFor({ outputDir }: { outputDir: string }, _optional = {}): ExportReport {
  return {
    outputDir, publicOrigin: "https://copy.example.test", basePath: "/handbook",
    routes: { succeeded: [{ path: "/", outputFile: "index.html", kind: "page", data: html }], failed: [] },
    assets: { succeeded: [], failed: [] }, skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [],
  };
}

function assertDisabled({ output }: { output: string }, _optional = {}) {
  assert.match(output, /aria-disabled="true">Sign in/);
  assert.match(output, /aria-disabled="true">Account/);
  assert.match(output, /aria-disabled="true">Reset password/);
  assert.match(output, /href="https:\/\/shop\.example\.test\/account"/);
  assert.match(output, /href="\/handbook\/about"/);
  assert.match(output, /method="get" action="\/handbook\/about"/);
  assert.match(output, /<button>Find<\/button>/);
  assert.match(output, /<button[^>]*\bdisabled\b[^>]*>Unsubscribe<\/button>/);
  assert.doesNotMatch(output, /\b(?:formaction|formmethod)=|fixture=/);
}

test("static hosts and folders disable member links and submitter-only POSTs", async t => {
  const outputDir = await mkdtemp(path.join(tmpdir(), "static-actions-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const published = await exportForPublish({ exportSiteBound: async () => reportFor({ outputDir }) })({});
  const upload = published.routes.succeeded[0]?.data ?? "";
  assertDisabled({ output: upload });
  assert.match(upload, /method="post" action="\/handbook\/forms\/contact\/submit"/, "a publish adapter may attach a hosted receiver");
  for (const route of ["/signin", "/account", "/reset-password", "/newsletter/confirm", "/newsletter/unsubscribe"]) {
    assert.ok(published.consentWarning?.includes(route), `publish names ${route}`);
  }
  assert.doesNotMatch(published.consentWarning ?? "", /fixture=/);

  await writeFile(path.join(outputDir, "index.html"), html);
  const folder = await disableServerForms({ report: reportFor({ outputDir }) });
  const output = await readFile(path.join(outputDir, "index.html"), "utf8");
  assertDisabled({ output });
  assert.doesNotMatch(output, /action="[^"]*\/forms\/contact\/submit/);
  assert.deepEqual(folder.droppedReferences.map(({ url }) => url).sort(),
    ["/account", "/forms/contact/submit", "/newsletter/confirm", "/newsletter/unsubscribe", "/reset-password", "/signin"]);
});
