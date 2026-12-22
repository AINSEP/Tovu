import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

/** Repo-root `content/themes/<tree>/<id>/scripts/theme-toggle.js`, read as shipped. */
export function themeToggleScriptPath({ tree, themeId }: { tree: 'static' | '__original-themes__/static'; themeId: string }, _optional = {}): string {
  return path.resolve(import.meta.dirname, '../../../../../../content/themes', tree, themeId, 'scripts/theme-toggle.js');
}

export interface ToggleRun {
  readonly reads: string[];
  readonly writes: Array<[string, string]>;
  readonly store: Map<string, string>;
  readonly attrs: Map<string, string>;
  readonly timers: Array<{ run: () => void; ms: number }>;
}

/** A `Date` whose "now" is read from `clock` each time, so a test can move it. */
function dateAt({ clock }: { clock: { now: number } }, _optional = {}): DateConstructor {
  return class extends Date {
    constructor(value?: number | Date) { super(value ?? clock.now); }
  } as DateConstructor;
}

/**
 * Runs the real shipped script in a fresh VM context with a fake DOM, fires DOM-ready, then one
 * click on the single fake toggle button. No timers run on their own: each `setTimeout` is captured
 * in `timers` for the caller to fire. `clock` fixes "now"; `click: false` leaves the mode unchosen.
 */
export function runThemeToggle(
  { scriptPath, scriptSrc, seeded }: { scriptPath: string; scriptSrc: string | undefined; seeded: Record<string, string> },
  { clock, click: clicks = true }: { clock?: { now: number }; click?: boolean } = {},
): ToggleRun {
  const timers: ToggleRun['timers'] = [];
  const FakeDate = clock === undefined ? Date : dateAt({ clock });
  const store = new Map(Object.entries(seeded));
  const reads: string[] = [];
  const writes: Array<[string, string]> = [];
  const attrs = new Map<string, string>();
  const readyCallbacks: Array<() => void> = [];
  const clickCallbacks: Array<() => void> = [];
  const button = { addEventListener: (_type: string, cb: () => void) => { clickCallbacks.push(cb); }, setAttribute: () => undefined };
  const document = {
    currentScript: scriptSrc === undefined ? null : { src: scriptSrc },
    documentElement: {
      setAttribute: (name: string, value: string) => { attrs.set(name, value); },
      removeAttribute: (name: string) => { attrs.delete(name); },
      getAttribute: (name: string) => attrs.get(name) ?? null,
    },
    addEventListener: (_type: string, cb: () => void) => { readyCallbacks.push(cb); },
    querySelectorAll: () => [button],
  };
  const localStorage = {
    getItem: (key: string) => { reads.push(key); return store.get(key) ?? null; },
    setItem: (key: string, value: string) => { writes.push([key, value]); store.set(key, value); },
  };
  const setTimeout = (run: () => void, ms: number) => timers.push({ run, ms });
  runInNewContext(readFileSync(scriptPath, 'utf8'), { document, localStorage, setTimeout, Date: FakeDate });
  for (const ready of readyCallbacks) ready();
  if (clicks) for (const click of clickCallbacks) click();
  return { reads, writes, store, attrs, timers };
}
