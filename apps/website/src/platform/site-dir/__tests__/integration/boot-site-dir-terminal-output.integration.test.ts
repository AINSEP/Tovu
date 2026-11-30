import "../helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { chatKernel } from "#src/platform/db/chat-kernel";
import { contentKernel } from "#src/platform/db/content-kernel";
import { workspaces } from "#src/platform/db/schema.sqlite";
import { openChatDb } from "#src/platform/db/sqlite/chat-db";
import { openRecoverableContentDb } from "#src/server/runtime/composition/open-site-content-db";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { bootSiteDir, closeSiteDirBoot } from "../../boot-site-dir.js";
import type { BootSiteDirDeps } from "../../ports.js";
import { runtimeSchemaVersion } from "../../schema-guard.js";
import type { SiteStorage } from "../../types.js";

// SEC-003-05: exercise the real file reader, both boot arms and the console logger's output.
// The injected store opener uses real in-memory SQLite kernels; no external server is contacted.
function fixture(
  { t, storage, templateId }: { t: TestContext; storage: SiteStorage; templateId: string },
  { dirName = "site" }: { dirName?: string } = {},
) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-boot-terminal-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, dirName);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name: "Terminal fixture" }));
  const runtime = runtimeSchemaVersion();
  const metaPath = path.join(dir, ".site-meta.json");
  const metaBytes = JSON.stringify({ siteId: "terminal-site", templateId, templateVersion: "1.0.0",
    schemaVersion: runtime.index, schemaTag: runtime.tag, createdAt: "2026-11-30", storage });
  fs.writeFileSync(metaPath, metaBytes);
  const db = openContentDb({ filePath: storage.kind === "sqlite" ? path.join(dir, "content.db") : ":memory:" });
  t.after(() => { if (db.$client.open) db.$client.close(); });
  db.insert(workspaces).values({ id: "terminal-workspace", name: "Terminal", slug: "terminal", createdAt: "2026-11-30" }).run();
  const chat = openChatDb({ filePath: ":memory:" });
  t.after(() => { if (chat.open) chat.close(); });
  const store = { storage, content: contentKernel({ store: db }), chat: chatKernel({ store: chat }),
    close: async () => { db.$client.close(); chat.close(); } };
  if (storage.kind === "sqlite") db.$client.close();
  const deps: BootSiteDirDeps = {
    openRecoverableContentDb,
    runBootDataRepairs: async () => {},
    normalizeSiteVaultAtBoot: async () => {},
    openSiteStore: async (input) => {
      assert.notEqual(storage.kind, "sqlite", "SQLite boot must open its own file");
      assert.deepEqual(input, { storage, dbPath: path.join(dir, "content.db"), chatDbPath: path.join(dir, "chat.db"), role: "owner" });
      return store;
    },
  };
  return { dir, deps, metaPath, metaBytes };
}

function captureWarnings({ t }: { t: TestContext }, _optional = {}): string[] {
  const warnings: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => {
    assert.equal(args.length, 1, "untrusted fields must not escape through a second logger argument");
    assert.equal(typeof args[0], "string");
    warnings.push(String(args[0]));
  });
  return warnings;
}

async function bootAndClose({ dir, deps }: { dir: string; deps: BootSiteDirDeps }, _optional = {}) {
  const result = await bootSiteDir({ dir, deps });
  try {
    assert.equal(result.workspaceId, "terminal-workspace", "unknown provenance must still boot");
    assert.equal(result.config.name, "Terminal fixture");
  } finally {
    await closeSiteDirBoot(result);
  }
}

function assertNoTerminalControls({ message }: { message: string }, _optional = {}) {
  for (const character of message) {
    const code = character.charCodeAt(0);
    assert.ok(code > 31 && (code < 127 || code > 159), "a provenance warning must contain no active C0, DEL or C1 control");
  }
}

const STORAGES: readonly SiteStorage[] = [
  { kind: "sqlite" }, { kind: "pglite" }, { kind: "postgres", secretRef: { env: "TOVU_TERMINAL_FIXTURE_URL" } },
];
const CONTROLS = String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i), 127,
  ...Array.from({ length: 32 }, (_, i) => 128 + i));

for (const storage of STORAGES) {
  test(`${storage.kind}: unknown template warning keeps readable provenance and quotes the site path`, async (t) => {
    const site = fixture({ t, storage, templateId: 'future "日本語"' });
    const warnings = captureWarnings({ t });
    await bootAndClose(site);
    assert.deepEqual(warnings, [`bootSiteDir: unrecognized .site-meta.json templateId "future \\"日本語\\"" at "${site.dir}" — proceeding (provenance only)`]);
    assert.equal(fs.readFileSync(site.metaPath, "utf8"), site.metaBytes);
  });

  test(`${storage.kind}: provenance warning neutralizes every C0/C1 control and ANSI/OSC input`, async (t) => {
    const templateId = `future${CONTROLS}\u001b[2J\u001b]52;c;clipboard\u0007\u001b]0;title\u001b\\tail\r\n\tend`;
    const site = fixture({ t, storage, templateId });
    const warnings = captureWarnings({ t });
    await bootAndClose(site);
    assert.equal(warnings.length, 1);
    const message = warnings[0]!;
    assertNoTerminalControls({ message });
    assert.ok(message.includes('templateId "future'));
    assert.ok(message.includes("\\u001b[2J"), "ANSI input is shown literally");
    assert.ok(message.includes("\\u001b]52;c;clipboard\\u0007"), "OSC input is shown literally");
    assert.ok(message.includes("\\r\\n\\tend"), "line breaks and tabs cannot forge another line");
    assert.ok(message.endsWith(` at "${site.dir}" — proceeding (provenance only)`));
    assert.equal(fs.readFileSync(site.metaPath, "utf8"), site.metaBytes, "output encoding must not rewrite metadata");
  });

  test(`${storage.kind}: provenance warning neutralizes controls in the resolved directory`, async (t) => {
    const site = fixture({ t, storage, templateId: "future" }, { dirName: "site-\u001b[2J\r\n\t-\u009b31m" });
    const warnings = captureWarnings({ t });
    await bootAndClose(site);
    assert.equal(warnings.length, 1);
    const message = warnings[0]!;
    assertNoTerminalControls({ message });
    assert.ok(message.includes('templateId "future" at "'));
    assert.ok(message.endsWith('/site-\\u001b[2J\\r\\n\\t-31m" — proceeding (provenance only)'));
    assert.equal(fs.readFileSync(site.metaPath, "utf8"), site.metaBytes);
  });

  test(`${storage.kind}: starter provenance stays silent`, async (t) => {
    const site = fixture({ t, storage, templateId: "starter" });
    const warnings = captureWarnings({ t });
    await bootAndClose(site);
    assert.deepEqual(warnings, []);
  });
}
