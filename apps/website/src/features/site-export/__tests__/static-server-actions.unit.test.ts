import { syncBuiltinESMExports } from "node:module";
import fs from "node:fs/promises";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

const scripted = '<button hidden data-site-search-open>Search</button>'
  + '<section class="wrap commerce-checkout"><a href="/handbook/products/desk">Open shop to buy</a></section>'
  + '<section class="wrap commerce-checkout"><a href="https://shop.example.test/products/desk">Open online shop</a></section>'
  + '<form data-commerce-checkout data-orders-url="/api/commerce/v1/workspaces/fixture/orders"><button>Buy now</button></form>'
  + '<script src="/commerce/checkout.js" defer></script>';

function reportFor({ outputDir }: { outputDir: string }, { data = html }: { data?: string } = {}): ExportReport {
  return {
    outputDir, publicOrigin: "https://copy.example.test", basePath: "/handbook",
    routes: { succeeded: [
      { path: "/", outputFile: "index.html", kind: "page", data },
      { path: "/about", outputFile: "about.html", kind: "page", data: "<p>About</p>" },
    ], failed: [] },
    assets: { succeeded: [], failed: [] }, skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [],
  };
}

function assertDisabled({ output }: { output: string }, _optional = {}) {
  assert.match(output, /aria-disabled="true">Account/);
  assert.match(output, /aria-disabled="true">Reset password/);
  assert.match(output, /href="https:\/\/shop\.example\.test\/account"/);
  assert.match(output, /href="\/handbook\/about"/);
  assert.match(output, /method="get" action="\/handbook\/about"/);
  assert.match(output, /<button>Find<\/button>/);
  assert.match(output, /<button[^>]*\bdisabled\b[^>]*>Unsubscribe<\/button>/);
  assert.doesNotMatch(output, /\b(?:formaction|formmethod)=|fixture=[23]/);
}

test("static hosts and folders disable member links and submitter-only POSTs", async t => {
  const outputDir = await mkdtemp(path.join(tmpdir(), "static-actions-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const published = await exportForPublish({ exportSiteBound: async () => reportFor({ outputDir }) })({});
  const upload = published.routes.succeeded[0]?.data ?? "";
  assertDisabled({ output: upload });
  assert.match(upload, /href="\/handbook\/signin\?fixture=1">Sign in/);
  assert.match(upload, /method="post" action="\/handbook\/forms\/contact\/submit"/, "a publish adapter may attach a hosted receiver");
  for (const route of ["/account", "/reset-password", "/newsletter/confirm", "/newsletter/unsubscribe"]) {
    assert.ok(published.consentWarning?.includes(route), `publish names ${route}`);
  }
  assert.doesNotMatch(published.consentWarning ?? "", /fixture=|\/signin/);

  await writeFile(path.join(outputDir, "index.html"), html);
  const folder = await disableServerForms({ report: reportFor({ outputDir }) });
  const output = await readFile(path.join(outputDir, "index.html"), "utf8");
  assertDisabled({ output });
  assert.match(output, /aria-disabled="true">Sign in/);
  assert.doesNotMatch(output, /fixture=/);
  assert.doesNotMatch(output, /action="[^"]*\/forms\/contact\/submit/);
  assert.deepEqual(folder.droppedReferences.map(({ url }) => url).sort(),
    ["/account", "/forms/contact/submit", "/newsletter/confirm", "/newsletter/unsubscribe", "/reset-password", "/signin"]);
});

test("static hosts and folders disable scripted search and on-site checkout but keep the external shop", async t => {
  const outputDir = await mkdtemp(path.join(tmpdir(), "static-widgets-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const report = () => reportFor({ outputDir }, { data: scripted });
  const published = await exportForPublish({ exportSiteBound: async () => report() })({});
  await writeFile(path.join(outputDir, "index.html"), scripted);
  const folder = await disableServerForms({ report: report() });
  const disk = await readFile(path.join(outputDir, "index.html"), "utf8");
  for (const output of [published.routes.succeeded[0]?.data ?? "", disk]) {
    assert.match(output, /<button[^>]*\bdisabled\b[^>]*>Search<\/button>/);
    assert.match(output, /<a aria-disabled="true">Open shop to buy<\/a>/);
    assert.match(output, /href="https:\/\/shop\.example\.test\/products\/desk"/);
    assert.match(output, /<form[^>]*\binert\b[^>]*>.*Buy now/);
    assert.doesNotMatch(output, /data-site-search-open|data-commerce-checkout|data-orders-url|\/commerce\/checkout\.js/);
  }
  for (const url of [
    "/api/search",
    "/api/commerce/v1/workspaces/:workspaceId/orders",
    "/api/commerce/v1/workspaces/:workspaceId/orders/:orderId/pay",
  ]) {
    assert.ok(folder.droppedReferences.some(reference => reference.url === url), `folder names ${url}`);
    assert.ok(published.consentWarning?.includes(url), `publish names ${url}`);
  }
});

test("a GET submit button cannot open a server-only page from a static copy", async t => {
  const outputDir = await mkdtemp(path.join(tmpdir(), "static-submit-links-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const data = '<form method="get" action="/handbook/about"><button>Read about us</button>'
    + '<button formaction="/handbook/account?fixture=1">Account details</button>'
    + '<button formaction="https://shop.example.test/account">Shop account</button></form>';
  const report = reportFor({ outputDir }, { data });
  await writeFile(path.join(outputDir, "index.html"), data);
  const published = await exportForPublish({ exportSiteBound: async () => report })({});
  const folder = await disableServerForms({ report });
  const disk = await readFile(path.join(outputDir, "index.html"), "utf8");
  for (const output of [published.routes.succeeded[0]?.data ?? "", disk]) {
    assert.match(output, /<button[^>]*\bdisabled\b[^>]*>Account details<\/button>/);
    assert.doesNotMatch(output, /fixture=1/);
    assert.match(output, /<button>Read about us<\/button>/);
    assert.match(output, /formaction="https:\/\/shop\.example\.test\/account"/);
  }
  assert.match(published.consentWarning ?? "", /\/account/);
  assert.deepEqual(folder.warnings?.[0]?.paths, ["/account"]);
});

test("folder export only keeps local GET forms and submitters that reach an exported page", async t => {
  const outputDir = await mkdtemp(path.join(tmpdir(), "static-get-forms-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const data = [
    '<form method="get" action="/handbook/api/search?fixture=search"><button>Search</button></form>',
    '<form method="GET" action="/handbook/api/p/plugin/x"><button>Plugin</button></form>',
    '<form method="get" action="/handbook/missing"><button>Missing</button></form>',
    '<form method="get" action="/handbook/robots.txt"><button>Robots</button></form>',
    '<form method="get" action="/handbook/about/?fixture=page"><button>Read more</button>',
    '<button formaction="/handbook/api/p/plugin/y">Plugin override</button>',
    '<button formaction="/handbook/about.html">Exported file</button></form>',
    '<form method="get" action="https://search.example.test/results"><button>External search</button></form>',
  ].join("");
  const report = reportFor({ outputDir }, { data });
  report.routes.succeeded.push({ path: "/robots.txt", kind: "well-known", outputFile: "robots.txt", data: "User-agent: *" });
  report.routes.failed.push({ path: "/missing", kind: "page", reason: "Fixture render failed" });
  await writeFile(path.join(outputDir, "index.html"), data);
  await writeFile(path.join(outputDir, "about.html"), "<p>About</p>");
  await writeFile(path.join(outputDir, "robots.txt"), "User-agent: *");

  const folder = await disableServerForms({ report });
  const disk = await readFile(path.join(outputDir, "index.html"), "utf8");
  assert.doesNotMatch(disk, /(?:form)?action="\/handbook\/(?:api\/|missing"|robots\.txt")/);
  assert.equal([...disk.matchAll(/method="dialog"/g)].length, 4);
  assert.match(disk, /method="get" action="\/handbook\/about\/\?fixture=page"/);
  assert.match(disk, /formaction="\/handbook\/about\.html"/);
  assert.match(disk, /<button[^>]*\bdisabled\b[^>]*>Plugin override<\/button>/);
  assert.match(disk, /action="https:\/\/search\.example\.test\/results"/);
  assert.deepEqual(folder.warnings?.[0]?.paths?.slice().sort(), [
    "/api/p/plugin/x", "/api/p/plugin/y", "/api/search", "/missing", "/robots.txt",
  ]);
});

test("publish preserves submitter overrides for native receiver forms", async t => {
  const outputDir = await mkdtemp(path.join(tmpdir(), "static-native-submitters-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const data = '<form id="contact" method="post" action="/handbook/forms/contact/submit">'
    + '<button formmethod="post">Send with POST</button>'
    + '<button formaction="/forms/contact/submit">Send to contact</button>'
    + '<button formaction="/api/site/comments">Send a comment</button></form>'
    + '<input type="submit" form="contact" formmethod="post" value="Send from outside">';
  const report = () => reportFor({ outputDir }, { data });
  const published = await exportForPublish({ exportSiteBound: async () => report() })({});
  const upload = published.routes.succeeded[0]?.data ?? "";
  assert.match(upload, /<button formmethod="post">Send with POST<\/button>/);
  assert.match(upload, /<button formaction="\/forms\/contact\/submit">Send to contact<\/button>/);
  assert.match(upload, /<input type="submit" form="contact" formmethod="post" value="Send from outside">/);
  assert.match(upload, /<button[^>]*\bdisabled\b[^>]*>Send a comment<\/button>/);
  assert.doesNotMatch(published.consentWarning ?? "", /\/forms\/contact\/submit/);
  assert.match(published.consentWarning ?? "", /\/api\/site\/comments/);

  await writeFile(path.join(outputDir, "index.html"), data);
  const folder = await disableServerForms({ report: report() });
  assert.doesNotMatch(await readFile(path.join(outputDir, "index.html"), "utf8"), /\b(?:formaction|formmethod)=/);
  assert.ok(folder.warnings?.[0]?.paths?.includes("/forms/contact/submit"), "the warning names the disabled form route");
});

test("the capped report lists disabled forms before links, so a link never pushes a form out", async t => {
  const outputDir = await mkdtemp(path.join(tmpdir(), "static-report-order-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const forms = Array.from({ length: 200 }, (_, index) => `<form method="post" action="/handbook/api/form-${index}"></form>`).join("");
  const report = reportFor({ outputDir }, { data: '<a href="/handbook/signin">Sign in</a>' });
  report.routes.succeeded.push({ path: "/forms-page", outputFile: "forms.html", kind: "page", data: forms });

  const folder = await disableServerForms({ report });

  assert.equal(folder.droppedReferences.length, 200);
  assert.deepEqual(folder.droppedReferences.filter(entry => entry.attribute !== "action"), []);
  assert.equal(folder.droppedReferenceCount, 201);
});

test("a failed folder write leaves every page available for retry and reporting", async t => {
  const outputDir = await mkdtemp(path.join(tmpdir(), "static-retry-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const data = '<form method="post" action="/handbook/forms/first/submit"></form>';
  const second = '<form method="post" action="/handbook/forms/second/submit"></form>';
  const report = reportFor({ outputDir }, { data });
  report.routes.succeeded.push({ path: "/second", outputFile: "second/index.html", kind: "page", data: second });

  await assert.rejects(disableServerForms({ report }), { code: "ENOENT" });
  await mkdir(path.join(outputDir, "second"));
  await writeFile(path.join(outputDir, "second/index.html"), second);
  const retried = await disableServerForms({ report });
  assert.match(await readFile(path.join(outputDir, "second/index.html"), "utf8"), /method="dialog"/);
  assert.deepEqual(retried.droppedReferences.map(ref => ref.url), ["/forms/first/submit", "/forms/second/submit"]);
});

test("folder forms without a method use GET for exported pages under a base path", async t => {
  const outputDir = await mkdtemp(path.join(tmpdir(), "static-default-get-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const data = '<form action="/handbook/about"><button>About</button></form>';
  await writeFile(path.join(outputDir, "index.html"), data);
  const folder = await disableServerForms({ report: reportFor({ outputDir }, { data }) });
  assert.equal(await readFile(path.join(outputDir, "index.html"), "utf8"), data);
  assert.deepEqual(folder.droppedReferences, []);
});

test("a short disk write preserves the last complete export until retry", async t => {
  const outputDir = await mkdtemp(path.join(tmpdir(), "static-short-write-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const file = path.join(outputDir, "index.html");
  await writeFile(file, html);
  const report = reportFor({ outputDir });
  const original = fs.writeFile;
  const write = t.mock.method(fs, "writeFile", async (target: string) => {
    await original(target, "partial");
    throw new Error("disk full");
  });
  const open = fs.open;
  const opened = t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    const handle = await open(...args);
    const writeBytes = handle.writeFile.bind(handle);
    t.mock.method(handle, "writeFile", async () => {
      await writeBytes("partial");
      throw new Error("disk full");
    });
    return handle;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(disableServerForms({ report }), /disk full/);
  } finally {
    opened.mock.restore();
    write.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(await readFile(file, "utf8"), html);
  assert.deepEqual(await fs.readdir(outputDir), ["index.html"]);
  const retry = await disableServerForms({ report });
  assert.equal(await readFile(file, "utf8"), retry.routes.succeeded[0]?.data);
});
