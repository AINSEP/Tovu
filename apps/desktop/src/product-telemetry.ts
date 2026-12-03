/** Electron policy over the shared product tracker, consent and native crash-upload ports. */
import path from 'node:path';
import { formatErrorForLog } from '@jini-ai/core';
import { createNoopTracker } from '@jini-ai/diagnostics/observability';
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import type { Tracker } from '@jini-ai/core/contracts/site/diagnostics-observability';
import { createTracker } from '@jini-ai/diagnostics/observability/node';
import { bootProductTelemetry } from '../../website/src/server/runtime/composition/product-telemetry.ts';
import type { ProductTelemetry, ProductConsent } from '@tovu/contracts/product-telemetry';
import { TOVU_ERROR_REDACTION_OPTIONS } from '@tovu/contracts/secret-redaction';
export interface DesktopProductLaunch { configPath: string; preferencePath: string; release: string }
export interface DesktopProductTelemetry {
  operations?: Pick<ObservabilityPort, "trackOperation">;
  tracker: Tracker; launch: DesktopProductLaunch | undefined;
  consentChanged(preference: ProductConsent): void;
  dispose(): Promise<void>;
}
interface CrashReporter {
  start(options: { submitURL: string; globalExtra: Readonly<Record<string, string>>; uploadToServer: boolean; compress: boolean }): void;
  setUploadToServer(enabled: boolean): void;
}

/** Electron owns native dumps; an SDK/configuration failure cannot fail the app's boot. O(1). */
function startNativeReporting({ active, product, readConsent, crashReporter, observabilityExportEnabled }: {
  observabilityExportEnabled: boolean; active: boolean; product: ProductTelemetry | undefined; readConsent: () => ProductConsent; crashReporter: CrashReporter;
}, { warn }: { warn: (message: string) => void }): boolean {
  if (!observabilityExportEnabled || !active || !product?.crashUpload || !readConsent().crashes) return false;
  try {
    crashReporter.start({ ...product.crashUpload, uploadToServer: true, compress: true });
    return true;
  } catch (error) { warn(`[product-telemetry] native crash reporting is unavailable Cause: ${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)}`); return false; }
}

/** Development has no implicit product config; an explicit path enables boot, not export permission.
 * @returns Paths and release only, or undefined. No reads. @complexity O(n) path length.
 */
export function desktopProductLaunch({ isPackaged, resourcesPath, preferencePath, version, env }: {
  isPackaged: boolean; resourcesPath: string; preferencePath: string; version: string; env: NodeJS.ProcessEnv;
}, _options = {}): DesktopProductLaunch | undefined {
  const configPath = env.TOVU_PRODUCT_TELEMETRY_CONFIG || (isPackaged ? path.join(resourcesPath, 'product-telemetry.json') : undefined);
  return configPath ? { configPath, preferencePath, release: `tovu-desktop@${version}` } : undefined;
}

/** Boot before children/windows; failed config stays inactive, with no dialog or child env.
 * Native dumps start only with launch-time consent. Enabling later cannot start collection.
 * @returns A tracker and owned disposal even in dev. @complexity Delegates to shared boot.
 */
export async function bootDesktopProductTelemetry({ launch, readConsent, crashReporter, observabilityExportEnabled = false, launchMode = 'fresh' }: {
  observabilityExportEnabled?: boolean; launch: DesktopProductLaunch | undefined; readConsent: () => ProductConsent; crashReporter: CrashReporter; launchMode?: 'fresh' | 'update';
}, { boot = bootProductTelemetry, warn = console.warn }: { boot?: typeof bootProductTelemetry; warn?: (message: string) => void } = {}): Promise<DesktopProductTelemetry> {
  const product = await bootMainProduct({ launch, observabilityExportEnabled, readConsent, boot });
  const { active, tracker } = productTrackingState({ product });
  const nativeStarted = startNativeReporting({ active, product, readConsent, crashReporter, observabilityExportEnabled }, { warn });
  const captureStarted = startedCapture({ active, readConsent, tracker, launchMode });
  captureStarted();
  return { tracker, operations: product?.observability, launch: active ? launch : undefined,
    consentChanged({ crashes }: ProductConsent) {
      if (nativeStarted && !crashes) crashReporter.setUploadToServer(false);
      captureStarted();
    },
    async dispose() { await product?.dispose(); },
  };
}

type BootedProduct = Awaited<ReturnType<typeof bootProductTelemetry>>;

function productTrackingState({ product }: { product: BootedProduct | undefined }, _optional = {}): { active: boolean; tracker: Tracker } {
  return { active: product?.active === true, tracker: product ? createTracker(product) : createNoopTracker({}) };
}

/** Boots product telemetry for the main process, or nothing without a launch. Split from `bootDesktopProductTelemetry` to keep it
 *  under the desktop complexity ceiling. */
function bootMainProduct({ launch, observabilityExportEnabled, readConsent, boot }: {
  launch: DesktopProductLaunch | undefined; observabilityExportEnabled: boolean; readConsent: () => ProductConsent; boot: typeof bootProductTelemetry;
}, _optional: Record<string, never> = {}): Promise<BootedProduct | undefined> {
  return launch ? boot({ ...launch, observabilityExportEnabled, processRole: 'desktop-main' }, { readConsent }) : Promise.resolve(undefined);
}

/** `app_started` at most once per launch, and only once usage consent and an installation id exist.
 *  Split from `bootDesktopProductTelemetry` to keep it under the desktop complexity ceiling. */
function startedCapture({ active, readConsent, tracker, launchMode }: {
  active: boolean; readConsent: () => ProductConsent; tracker: Tracker; launchMode: 'fresh' | 'update';
}, _optional: Record<string, never> = {}): () => void {
  let started = false;
  return () => {
    const consent = readConsent();
    if (!active || started || !consent.usage || !consent.installationId) return;
    started = true;
    void tracker.capture({ name: 'app_started', userId: 'system' }, { properties: { launchMode } });
  };
}

/** Parent-observed exits deliberately carry no site directory, title, executable or log text. */
export function reportDesktopProcessGone({ tracker, type, reason }: { tracker: Tracker; type: string; reason: string }, _options = {}): void {
  if (reason === 'clean-exit') return;
  tracker.error({ error: new Error('process gone') }, { context: { operation: 'desktop.process_gone', attributes: { process: type, code: reason } } });
}

/** Supervisor owns unexpected-exit classification and invokes this exactly once per child. */
export function reportDesktopServerExit({ tracker, code, signal }: { tracker: Tracker; code: number | null; signal: string | null }, _options = {}): void {
  tracker.error({ error: new Error('site server exited') }, { context: { operation: 'desktop.server_exit',
    attributes: { ...(code === null ? {} : { code }), ...(signal === null ? {} : { signal }) } } });
}
