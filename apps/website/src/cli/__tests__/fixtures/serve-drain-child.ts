/** Real serve boot with fixture-only admission and phase hooks. Never imported by production. */
import express from "express";
import { sql } from "kysely";
import { runServeCommand } from "../../commands/serve.js";
import { initSite } from "../../../server/runtime/composition/site-dir.js";
import { createServingApp } from "../../../server/runtime/composition/serving-app.js";
import { siteStoreHooksFor } from "../../../server/runtime/composition/site-deps/store-close-hooks.js";
import { ensureAssistantDaemonReady } from "../../../server/runtime/lifecycle/daemon-supervisor.js";
import type { DrainEvent } from "../helpers/serve-drain-witness.js";

type ServeDeps = Parameters<typeof createServingApp>[0];
const state = { scopeRetired: false, saveCommitted: false };
let workspaceId: string | undefined;
let releaseSave!: () => void;
const saveMayFinish = new Promise<void>(resolve => { releaseSave = resolve; });

function phase(required: Omit<DrainEvent, "tovuDrain">, _optional = {}): void {
  process.send?.({ tovuDrain: true, ...required });
}

/** Query the very same kernel used by the save; opening another connection would conceal close. */
function observeControl({ deps }: { deps: ServeDeps }, _optional = {}): void {
  process.on("message", message => {
    const command = (message as { tovuDrainCommand?: string } | null)?.tovuDrainCommand;
    if (command === "scope-retired") {
      state.scopeRetired = true; phase({ phase: "scope-retired" });
    }
    if (command === "probe-store") {
      void deps.contentKernel!.query(sql`SELECT 1`).then(
        () => phase({ phase: "store-probed", probeOpen: true }),
        () => phase({ phase: "store-probed", probeOpen: false }),
      );
    }
  });
}

/** Commit only after Stop enters the actual worker drain, before finishing the admitted reply. */
function mountSave({ deps }: { deps: ServeDeps }, _optional = {}) {
  const app = express();
  app.post("/__tovu_drain_fixture/save", (_request, response, next) => {
    phase({ phase: "save-entered" });
    void saveMayFinish.then(async () => {
      await deps.contentKernel!.execute(sql`UPDATE posts SET title = ${"T03 save admitted before Stop"}`);
      state.saveCommitted = true;
      phase({ phase: "save-committed" });
      response.end("saved");
    }).catch(next);
  });
  return app;
}

/** Decorate existing lifecycle ports; all production workers, routes and close hooks still run. */
function witnessedServingApp(deps: ServeDeps, optional: Parameters<typeof createServingApp>[1] = {}) {
  if (!deps.contentKernel) throw new Error("The shutdown fixture has no composed content kernel.");
  workspaceId = deps.workspaceId;
  const hooks = siteStoreHooksFor({ routeDeps: deps });
  if (!hooks) throw new Error("The shutdown fixture has no owned store lifecycle hooks.");
  hooks.beforeStoreClose({ drain: async () => { phase({ phase: "store-close-start", ...state }); } });
  observeControl({ deps });
  const app = mountSave({ deps });
  const serving = createServingApp(deps, optional);
  app.use(serving.app);
  const stopOutbox = serving.outboxDrainer.stop;
  return { ...serving, app, outboxDrainer: { ...serving.outboxDrainer, stop: async () => {
    phase({ phase: "workers-draining" });
    releaseSave();
    await stopOutbox();
  } } };
}

async function main(_required = {}, _optional = {}): Promise<void> {
  const [dir, rawPort] = process.argv.slice(2);
  if (!dir || !rawPort) throw new Error("The shutdown fixture requires its temporary site directory and loopback port.");
  await initSite({ dir, name: "T03 graceful drain", storage: { kind: "sqlite" } });
  await runServeCommand({ dir, port: rawPort, host: "127.0.0.1" }, { createServingApp: witnessedServingApp });
  await ensureAssistantDaemonReady({}, {});
  phase({ phase: "ready", workspaceId });
}

await main({});
