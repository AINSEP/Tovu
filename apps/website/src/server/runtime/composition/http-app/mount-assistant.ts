import { registerUpdateCard } from "#src/server/inbound/admin-http/routes/system/update-card";
/**
 * @file The assistant half of `createApp`'s registrations: the BYOK module (built once, its boot pass tracked), the admin assistant
 * and chats modules, settings/execution tabs, the BYOK routes and the AG-UI canary. `internalRouter` and the boot-work collector are
 * handed in by `createApp`. Registration order is behaviour. Moved verbatim out of `app.ts`.
 */

import { registerAdminMcp } from "../modules/admin-mcp.js";
import { createAssistantModule } from "../modules/assistant.js";
import { createAssistantChatsModule } from "../modules/assistant-chats.js";
import { createAssistantSettingsModule } from "../modules/assistant-settings.js";
import { createAssistantExecutionModule } from "../modules/assistant-execution.js";
import { createAssistantByokModule } from "../modules/assistant-byok.js";
import { randomUUID } from "node:crypto";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createAdminAgUiApprovals } from "#src/assistant/admin-ag-ui-approvals";
import { bindDaemonApprovalAnswer, createAssistantAgUiModule } from "../modules/assistant-ag-ui.js";
import type { CreateAppOptions } from "../create-app-options.js";
import { mountRoutes } from "./module-handles.js";
import { trackByokBootWork } from "../site-app-boot-work.js";
import type { Router } from "express";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { siteAppBootWorkByDeps } from "../site-app-boot-work.js";
import type { ErrorBoundMountInput } from "./module-handles.js";
import { siteLocalAccess } from "../../boot/local-access.js";
import { acceptsDesktopOwnerCapability, bootLocalOwnerSignIn } from "../../boot/local-owner-signin.js";
import { readSeparateProviderKeys } from "#src/server/inbound/admin-http/routes/assistant/provider-key-preference";
import { ROUTINES_RELEASE_ENABLED } from "@tovu/contracts/routines";

/** Builds the BYOK assistant module once, tracks its boot pass, and mounts the admin/BYOK assistant surfaces and the daemon-facing router, in registration order. */
/** @param required.reporter The site composition's one reporter (`createApp`'s), so BYOK tool incidents share its records. */
export function mountAssistant({ app, routeDeps, errors, internalRouter, bootWorkByDeps, reporter }: ErrorBoundMountInput & { internalRouter: Router; bootWorkByDeps: typeof siteAppBootWorkByDeps; reporter: ErrorReporter },
  options: Pick<CreateAppOptions, "assistantToolSurface" | "activateAssistantFederation" | "recoverAssistantChatRuns" | "assistantRoutineBoot" | "onBootWork" | "onShutdown" | "mountAssistantRoutines"
    | "routines" | "routinesReleaseEnabled" | "routineApprovalReceiptsFor" | "siteStorage"> = {}): void {
  const byokAssistantModule = bootAssistantByok({ app, errors, routeDeps, internalRouter, bootWorkByDeps, reporter }, options);
  options.onShutdown?.({ shutdown: () => byokAssistantModule.shutdownNativeApiTurns({}) });
  options.onShutdown?.({ shutdown: () => {
    void byokAssistantModule.shutdownDesktopSiteTools({}, {}).catch(error => {
      reporter.record({ error, step: "Close desktop site tools", operation: "desktop-site-tools.shutdown" });
    });
  } });

  // `TOVU_ADMIN_ASSISTANT=off` — a real disable: the four admin-assistant route modules below are
  // never mounted, matching ADR-054's visitor-assistant posture (no endpoint, not a hidden widget).
  // `createAssistantSettingsModule`/`createAssistantExecutionModule` stay mounted unconditionally —
  // the first is the PUBLIC assistant's master switch (a different product), and the second is the
  // settings tab that would have to render the off state. See `admin-assistant-enabled.ts`.
  //
  // Reads `routeDeps.adminAssistantEnabled` (computed once in `createRouteDeps()`/`createSiteRouteDeps()`)
  // rather than calling `isAdminAssistantEnabled()` again here — see `routes/types.ts`'s
  // `adminAssistantEnabled` field doc: the admin SPA's `GET .../assistant/settings` response threads
  // the SAME field, so a second, separate read here could never end up disagreeing with what that
  // response reports.
  const adminAssistantEnabled = routeDeps.adminAssistantEnabled;

  // ADR-049: the admin assistant's tool-execution/run surface, composed from the published
  // `@jini-ai/core` + `@jini-ai/daemon` + `@jini-ai/node-host` kernel — see `src/assistant/`.
  // The admin AG-UI approval table (P6-T2.T): one per host, shared by the AG-UI route (park and
  // resume) and the owned Stop (which settles what a stopped run parked). Composed whenever the
  // admin assistant is; reachable only through the AG-UI canary route, whose client default stays off.
  // The answer goes to the store the approval parked in: a SITE tool parks in this process's BYOK
  // exchange store, a frontend `page.*` tool in the daemon's. Local first, the daemon as fallback.
  const adminAgUiApprovals = createAdminAgUiApprovals({ nowMs: () => routeDeps.clock.nowMs(), scheduler: createTimeoutScheduler({}),
    newInterruptId: randomUUID, reportError: reporter,
    answerExchange: bindDaemonApprovalAnswer({ observability: routeDeps.observability,
      deliver: (required, optional) => byokAssistantModule.toolSurface.surfaceExchanges.deliver(required, optional) }) });
  // Shutdown forgets every park and clears its timer, so no expiry fires under a closing store and
  // a late resume gets the plain refusal; the daemon closes the held exchanges as it stops.
  options.onShutdown?.({ shutdown: () => adminAgUiApprovals.shutdownAdminApprovals() });
  if (adminAssistantEnabled) {
    mountRoutes({ app, errors, mod: createAssistantModule({ routeDeps, byokSurfaceExchanges: byokAssistantModule.toolSurface.surfaceExchanges }, { approvals: adminAgUiApprovals }) });

    // Durable transcripts live in the site's storage, separate from the daemon's run execution.
    mountRoutes({ app, errors, mod: createAssistantChatsModule(routeDeps, {
      recoverInterrupted: options.recoverAssistantChatRuns,
      onBootWork: options.onBootWork,
      ...(options.assistantRoutineBoot ? { routineBoot: options.assistantRoutineBoot } : {}),
    }) });
  }

  // The AI Assistant admin section's 2 settings routes (GET/PUT the public assistant's master
  // switch). Registered next to `createAssistantModule` for readability only — the two modules share
  // no dependencies and no path prefix (see `modules/assistant-settings.ts`'s header), and both sit
  // inside the `/api/admin` session gate, so this position is not load-bearing.
  mountRoutes({ app, errors, mod: createAssistantSettingsModule(routeDeps) });
  // Routines (P3-T1a.T): mounted even with the admin assistant off, so the API answers its refusal copy.
  options.mountAssistantRoutines?.({ app });
  // The same admin section's "Execution mode" tab — Local CLI detection + BYOK connection
  // test/model discovery. Separate module from the settings pair above for the reason
  // `modules/assistant-execution.ts`'s header gives (stateless egress probes, not settings CRUD).
  mountRoutes({ app, errors, mod: createAssistantExecutionModule({
    ...routeDeps, separateProviderKeys: ({ principalId }) => readSeparateProviderKeys({ deps: routeDeps, principalId }),
  }) });
  // 2026-08-04: the admin dock's "API · BYOK" execution mode — a second, provider-direct run path
  // alongside `createAssistantModule`'s daemon proxy above. Composes its own registry/executor over
  // the SAME `buildAssistantToolRegistrations` catalog the daemon uses (see `modules/assistant-byok.ts`'s
  // header for the full trace and disclosed gaps). Reuses this SAME `routeDeps` — the whole reason
  // this can be a second, independent composition rather than a daemon-process change. Routes only —
  // the module itself (and its `toolSurface`) was already built above, so
  // `createAssistantModule`'s redemption proxy shares the exact same confirmation store.
  if (adminAssistantEnabled) {
    mountRoutes({ app, errors, mod: byokAssistantModule });

    // ADR-059 (2026-08-18): the admin assistant's AG-UI canary transport — additive, flagged,
    // deletable. Wraps the SAME daemon-backed run lifecycle `createAssistantModule` above proxies
    // (via `assistant-daemon-client.ts`'s shared `fetchAgentDaemon`, extracted from that module this
    // same dispatch), translating its wire frames into real AG-UI SSE events. Does not touch, and is
    // not touched by, either existing execution path. See `modules/assistant-ag-ui.ts`'s header.
    mountRoutes({ app, errors, mod: createAssistantAgUiModule(routeDeps, { reporter, approvals: adminAgUiApprovals }) });
  }
}

/** Build the tool surface once, track its boot and bind its internal routes. */
function bootAssistantByok(
  { app, errors, routeDeps, internalRouter, bootWorkByDeps, reporter }: ErrorBoundMountInput & {
    internalRouter: Router; bootWorkByDeps: typeof siteAppBootWorkByDeps; reporter: ErrorReporter;
  },
  options: Pick<CreateAppOptions, "assistantToolSurface" | "siteStorage" | "routinesReleaseEnabled" | "routines"
    | "routineApprovalReceiptsFor" | "activateAssistantFederation" | "onBootWork">,
) {
  // Serving composition supplies the bound routine commands (`modules/serving-routine-tools.ts`); absent or flag off, no routine tool exists.
  const routines = (options.routinesReleaseEnabled ?? ROUTINES_RELEASE_ENABLED) ? options.routines : undefined;
  // Restrict the host to mode operations. The MCP connection never enters assistant dependencies.
  const localAccess = siteLocalAccess.owned() && bootLocalOwnerSignIn.routineDesktopEligible ? {
    mode: siteLocalAccess.mode, set: siteLocalAccess.set,
    acceptsCapability: acceptsDesktopOwnerCapability, appendCookie: siteLocalAccess.appendCookie,
  } : undefined;
  // Built ONCE, by calling `createAssistantByokModule` here (rather than at its original position
  // below) so its returned `.toolSurface` can be handed to `createAssistantModule` immediately after
  // — never folded into `routeDeps` (that bag already carries 53 back-edges into this file, a
  // tracked architectural metric; see `npm run check:architecture`). Deliberately NOT
  // `createAdminCommandSurface(routeDeps)` called directly here: that would add a new edge from this
  // file straight to `admin-command-surface.ts`, and measuring with `check:architecture` showed that one
  // edge alone regresses the "core size" metric (it flips ~17 files into the core classification,
  // both fan-in and fan-out above the graph median) — this file already transitively reaches that
  // module THROUGH `createAssistantByokModule`, so reading the value off its return object is free.
  // See `AssistantByokModuleHandle`'s own doc for the full trace.
  // Same serving-only rule as federation below: an export/inspection app is dropped after use, and a plugin-change
  // subscription on the site-wide contributions would keep its whole tool registry alive.
  const byokAssistantModule = createAssistantByokModule({ routeDeps, reporter }, { toolSurface: options.assistantToolSurface, siteStorage: options.siteStorage, followPluginChanges: options.activateAssistantFederation === true, ...(routines ? { routines } : {}),
    ...(localAccess ? { localAccess } : {}),
    ...(options.routineApprovalReceiptsFor ? { routineApprovalReceiptsFor: options.routineApprovalReceiptsFor } : {}) });
  trackByokBootWork({ routeDeps, byokAssistantModule, bootWorkByDeps }, options);
  // Through the handle, not a direct import, for the same zero-new-edge reason as `toolSurface` above.
  byokAssistantModule.registerToolExecRoutes({ router: internalRouter });
  byokAssistantModule.registerAdminToolCallRoute({ app, errors });
  registerUpdateCard({ app, errors, deps: routeDeps,
    execute: (call, options) => byokAssistantModule.toolSurface.executor.execute(call, options) });

  // Export/inspection apps keep federation cold; only serving composition binds process listeners.
  if (options.activateAssistantFederation) {
    byokAssistantModule.activateServerFederation({ router: internalRouter }, {});
    registerAdminMcp({ router: internalRouter, deps: routeDeps, surface: byokAssistantModule.toolSurface, reporter: errors.reporter });
  }

  return byokAssistantModule;
}
