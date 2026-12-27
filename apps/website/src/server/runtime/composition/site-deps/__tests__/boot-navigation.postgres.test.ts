import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { sql } from "kysely";
import { SqlMenuRepo } from "@jini-ai/cms/navigation/sql";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import { LocalFsBlobStore } from "@jini-ai/cms/media/node";
import { dropDatabase, freshPostgresContentDatabase } from "#src/platform/db/__tests__/postgres-database";
import { type ContentKernel, schemaErasedKernel } from "#src/platform/db/content-kernel";
import { NAVIGATION_TABLES } from "#src/platform/db/content-tables";
import { seedWorkspaces } from "#src/platform/db/kernel/__tests__/content-seeds";
import { openPostgresKernel } from "#src/platform/db/kernel/drivers/postgres";
import type { ContentDatabase } from "#src/platform/db/content-database.generated";
import { startBootData } from "../boot-data.js";

const workspaceId = "workspace-navigation";
const clock = { nowMs: () => 0, nowIso: () => "1970-01-01T00:00:00.000Z" };

async function waitForBlockedRebuilds({ kernel }: { kernel: ContentKernel }) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const [row] = await kernel.query<{ count: string }>(sql`
      select count(*) as count from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock'
        and (query like 'delete from "nav_location_bindings"%' or query like '%pg_advisory_xact_lock%')
    `);
    if (Number(row?.count) === 2) return;
    await delay(20);
  }
  assert.fail("Both boot rebuilds should reach a database lock");
}

async function seedMenu({ kernel }: { kernel: ContentKernel }) {
  await seedWorkspaces(kernel, [workspaceId]);
  const repo = new SqlMenuRepo({ kernel: schemaErasedKernel({ store: kernel }), tables: NAVIGATION_TABLES });
  await repo.save({
    id: "main-menu", workspaceId, slug: "main", title: "Main", status: "published",
    doc: { type: "menu", version: 1, items: [] }, locations: ["header"], updatedAt: clock.nowIso(), version: 1,
  });
}

async function settleBoot({ boot }: { boot: ReturnType<typeof startBootData> }) {
  await Promise.all([boot.menuBindingsReady, boot.commentsReady, boot.mediaTransformReady, boot.blobHydrationReady]);
}

test("concurrent boots rebuild an empty navigation index without a uniqueness error", async (t) => {
  const database = `boot_navigation_${process.pid}`;
  const connectionString = freshPostgresContentDatabase(database);
  const monitor = openPostgresKernel<ContentDatabase>({ connectionString });
  const locker = openPostgresKernel<ContentDatabase>({ connectionString });
  const kernels = [0, 1].map(() => openPostgresKernel<ContentDatabase>({ connectionString }));
  const dir = await mkdtemp(path.join(tmpdir(), "boot-navigation-"));
  t.after(async () => {
    await Promise.all([monitor.close(), locker.close(), ...kernels.map(kernel => kernel.close())]);
    dropDatabase({ database });
    await rm(dir, { recursive: true, force: true });
  });
  await seedMenu({ kernel: monitor });

  const failures: string[] = [];
  const consoleLogger = {
    ...createConsoleLogger({ prefix: "test" }),
    error: ({ message }: { message: string }) => { failures.push(message); },
  };
  const start = (kernel: ContentKernel) => startBootData({
    kernel, clock, workspaceId, dbPath: path.join(dir, "content.db"),
    idGen: { newId: randomUUID },
    resolvedSiteBinding: { name: "navigation-fixture", dir, dirOverridden: true, switcherCompatible: false },
    blobStore: new LocalFsBlobStore({ rootDir: dir }),
    consoleLogger,
  });

  // Let both boots start against an empty index before either can replace its contents.
  const boots = await locker.transaction(async () => {
    await locker.execute(sql`lock table nav_location_bindings in share mode`);
    const started = kernels.map(start);
    await waitForBlockedRebuilds({ kernel: monitor });
    return started;
  });
  await Promise.all(boots.map(boot => settleBoot({ boot })));

  assert.deepEqual(failures.filter(message => message.startsWith("rebuildNavLocationBindings")), []);
  const [firstBoot] = boots;
  assert.ok(firstBoot, "The first navigation boot produces dependencies");
  assert.deepEqual(await firstBoot.navLocationBindingRepo.findByLocation({ workspaceId, locationKey: "header" }), {
    workspaceId, locationKey: "header", menuId: "main-menu",
    boundAt: clock.nowIso(),
  });
});
