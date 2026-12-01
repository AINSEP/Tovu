/**
 * @file Test support for `app/*.render.test.ts`: renders ONE shell component from its own module
 * into a real React root, so a test drives it with real DOM events and coverage lands on that
 * component's file rather than on `App.tsx`. The jsdom, its host stand-ins (`matchMedia`,
 * `ResizeObserver`, `scrollIntoView`) and the `.css` resolve hook all come from
 * `app-render-harness.ts` — one copy of each per test process — which also means react-dom loads
 * only after the DOM globals exist. Not a test file itself.
 */
import { dom } from '../app-render-harness.js';
export { act, dom, settle, site, mount, useFakeFolders, fakeSiteSettings, type Mounted } from '../app-render-harness.js';
import type { RunnerInventoryBridge } from '../runner-api.js';

/** The slice of `node:test`'s context these helpers need. */
export interface TestContext {
  after: (fn: () => void) => void;
}

/**
 * Put a desktop bridge on `window.tovuRunner` for one test — only the methods that test names; a
 * hook that finds a method missing takes its own no-bridge path — and restore the previous one after.
 */
export function installBridge({ t, bridge }: { t: TestContext; bridge: Partial<RunnerInventoryBridge> }, _options = {}): void {
  const previous = dom.window.tovuRunner;
  dom.window.tovuRunner = bridge as RunnerInventoryBridge;
  t.after(() => { dom.window.tovuRunner = previous; });
}

/** Telemetry reports sent while a test runs, through the preload's `window.tovuTelemetry` seam. */
export function recordTelemetry({ t }: { t: TestContext }, _options = {}): unknown[] {
  const previous = dom.window.tovuTelemetry;
  const payloads: unknown[] = [];
  dom.window.tovuTelemetry = { report: ({ payload }: { payload: unknown }, _options = {}) => { payloads.push(payload); } };
  t.after(() => { dom.window.tovuTelemetry = previous; });
  return payloads;
}
