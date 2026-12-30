/**
 * @file The desktop's one incident owner and its product-telemetry boot, bound to Electron. Extracted
 * from `main/index.ts`; the decisions live in `product-telemetry-boot.ts`, this module only binds them.
 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, crashReporter, dialog, ipcMain, Menu, webContents } from "electron";
import { createTracker } from "@jini-ai/observability/node";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { createErrorCatalog } from "@jini-ai/core/errors/catalog";
import { createErrorReporter, NOOP_OPERATION_TRACKER } from "@jini-ai/core/errors/reporter";
import { createJsonConsoleLogger } from "@jini-ai/core/primitives";
import { createSystemClock } from "@jini-ai/platform/system";
import { createTovuErrorReporter } from "../../../../website/src/server/runtime/composition/error-reporter.ts";
import { resolveJiniVersion } from "../../../../website/src/server/runtime/composition/build-constants.ts";
import { keepCrashDumpsLocally } from "../../local-crash-dumps.ts";
import type { createWindowRecovery } from "../windows/window-recovery.ts";
import { armDesktopProcessReporting, armFirstProductConsent, createDesktopProductState, initializeDesktopProductTelemetry as initializeProductTelemetryIn,
  type ProductTelemetryBootArgs } from "./product-telemetry-boot.ts";
import { desktopPreferencesPath } from "./updater-wiring.ts";

/** The product state, versions, incident reporter and operation tracker, created once at module load. */
export function createDesktopIncidents({ localFailurePort }: { localFailurePort?: ObservabilityPort } = {}, _optional = {}) {
  /** The product telemetry handle (a no-op until boot) and the listeners `before-quit` disposes. */
  const productState = createDesktopProductState();
  // The packaged shell owns these versions. Resources/website cannot resolve the shell's core package.
  const desktopVersions = {
    app: app.getVersion(),
    jini: resolveJiniVersion({ coreEntry: fileURLToPath(import.meta.resolve("@jini-ai/core/errors/reporter")) }, { read: fs.readFileSync }),
  };
  // Keep one incident owner before readiness and across the switch to consent-aware destinations.
  const localFailureTracker = createTracker({ observability: localFailurePort });
  const desktopReporter = createTovuErrorReporter({
    logger: createJsonConsoleLogger({ event: "desktop.telemetry" }), clock: createSystemClock(), versions: desktopVersions,
    tracker: { error: (required, optional) => {
      localFailureTracker.error(required, optional);
      return productState.product.tracker.error(required, optional);
    } },
  }, { createReporter: createErrorReporter, createCatalog: createErrorCatalog });
  armDesktopProcessReporting({ state: productState, reporter: desktopReporter });
  const desktopOperations: Pick<ObservabilityPort, "trackOperation"> = {
    trackOperation: (input) => productState.product.operations?.trackOperation(input) ?? NOOP_OPERATION_TRACKER,
  };
  return { productState, desktopVersions, desktopReporter, desktopOperations };
}

/** Bind the approved product ports before a window or child can send a signal. */
export async function initializeDesktopProductTelemetry(
  { state, reporter, monitor, isShellPage, recoverDesktopWindow }: Pick<ProductTelemetryBootArgs, "state" | "reporter" | "monitor" | "isShellPage"> & {
    recoverDesktopWindow: ReturnType<typeof createWindowRecovery<BrowserWindow>>;
  },
  _optional = {},
): Promise<void> {
  const preferencePath = desktopPreferencesPath();
  await keepCrashDumpsLocally({ crashReporter, boot: ({ crashReporter }) => initializeProductTelemetryIn({ app, processInfo: process, crashReporter, ipcMain, webContents, windows: BrowserWindow,
    preferencePath, isShellPage, monitor, state,
    reporter,
    recoverRenderer: ({ contents, failure, attributes }) => {
      const window = BrowserWindow.getAllWindows().find(candidate => candidate.webContents === contents);
      if (!window || window.isDestroyed()) return false;
      recoverDesktopWindow({ ...failure, window, retry: () => window.reload() }, { attributes });
      return true;
    },
    armConsent: () => armFirstProductConsent<BrowserWindow>({ app, dialog, menu: Menu, preferencePath, state }) }) });
}
