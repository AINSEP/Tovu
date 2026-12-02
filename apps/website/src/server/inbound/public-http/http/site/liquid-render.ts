import { Liquid, Hash, type Tag, type TagToken, type Context, type FS } from "liquidjs";

import type { JsonObject } from "@jini-ai/core/primitives";
import { DEFAULT_SITE_TIME_ZONE, normalizeTimeZone } from "@jini-ai/cms/widgets/date-label";
import { lintLiquidTemplate } from "#src/features/theme/liquid-allowlist";
import type { SiteRenderContext } from "@jini-ai/cms/public-http/http/site/render-context";
import { renderBlockSeam } from "./render/blocks.js";
import { buildTemplateRenderData } from "./render/template-render-data.js";
import type { SandboxRenderResult } from "@jini-ai/sandbox/node-worker";
import type { SandboxRenderInput } from "./render/template-render-data.js";

/**
 * @file The Liquid engine and the render logic `liquid-worker.ts` runs (ADR-020 Tier 2). Split out
 * of the worker entry so the logic is importable: the entry only checks it is inside a
 * `worker_threads` Worker and posts this module's result back, while the V8 coverage of the worker
 * thread itself is suppressed by design (`worker-sandbox.test.ts`). Only ever loaded on the main
 * thread by tests; production loads it inside the isolated worker via `liquid-worker.ts`.
 *
 * Purpose:
 * Owns the Liquid engine construction, the `render_block` custom tag (the
 * seam back into Tovu's trusted component registry — `COMPONENTS`, imported
 * from `render.ts`), and the render-time data shaping that used to live in
 * `render.ts`'s in-process `renderLiquidBody`. Runs a second, defensive
 * allowlist check (`lintLiquidTemplate`) immediately before rendering, in
 * case a template changed on disk after `loadTheme()` validated it.
 *
 * Filesystem hardening: LiquidJS's *default* engine config is not
 * filesystem-inert — verified empirically, `new Liquid()` with no explicit
 * `fs` option reads real files relative to `root: ["."]`. The tag allowlist
 * (`lintLiquidTemplate`) already blocks the only tags that can trigger a
 * file read (`include`/`render`/`layout`/`block`), but this engine is also
 * constructed with an explicit `fs` adapter whose every method reports "not
 * found" — a second, redundant guarantee that holds even if the allowlist
 * had a gap.
 */

/**
 * Key under which the live `SiteRenderContext` is handed to a template engine's `render_block`
 * seam. Never part of the data a template can name: the Liquid worker puts it in the render scope
 * (where the tag reads it back with `ctx.getSync`), the Handlebars worker puts it in a private `@`
 * data frame that its own allowlist refuses to let a template address.
 */
const RENDER_CTX_KEY = "__siteCtx";

function denyFileRead({ filepath }: { filepath: string }, _optional = {}): never {
  throw new Error(`filesystem access disabled for theme templates: ${filepath}`);
}

/** Reports every path as absent; every LiquidJS `fs` read goes through this and fails closed. */
export const NO_ACCESS_FS: FS = {
  exists: async () => false,
  existsSync: () => false,
  readFile: async (filepath: string) => denyFileRead({ filepath }),
  readFileSync: (filepath: string) => denyFileRead({ filepath }),
  resolve: (_dir: string, file: string) => file,
  dirname: () => "",
  sep: "/",
};

/** `{% render_block %}` — the seam back into Tovu's trusted component registry, registered on every engine. */
const RENDER_BLOCK_TAG = {
  parse(this: Tag, token: TagToken) {
    (this as Tag & { hash: Hash }).hash = new Hash(token.args);
  },
  *render(this: Tag, ctx: Context): Generator<unknown, string, unknown> {
    const props = (yield (this as Tag & { hash: Hash }).hash.render(ctx)) as JsonObject;
    const siteCtx = ctx.getSync([RENDER_CTX_KEY]) as SiteRenderContext | undefined;
    if (!siteCtx) return `<!-- render_block: no site context -->`;

    // SPEC-043/ADR-047 §2a W-004: `{% render_block region: "footer" %}` — a theme-declared widget
    // region, resolved over the SAME seam as `component:` (ADR-047 §2a: "no new Liquid capability
    // required" — a region is a `render_block` call over a resolved, ordered widget list instead of
    // a single component). `renderBlockSeam` (render.ts) owns that resolution and is shared with the
    // Handlebars tier's own `render_block` helper.
    return renderBlockSeam({ ctx: siteCtx, props });
  },
};

/**
 * One engine for the site zone `timeZone` (an already-normalized IANA name). LiquidJS reads the
 * `| date:` filter's zone from the ENGINE's `timezoneOffset` option, never from a per-render option,
 * so the zone is fixed at construction (Bug D follow-up, 2026-10-22). Without it the filter formatted
 * in the process's own zone (UTC in every deployment), so a post a Los Angeles site published at
 * 11pm showed the next day.
 */
function createLiquidEngine({ timeZone }: { timeZone: string }, _optional: Record<string, never> = {}): Liquid {
  const engine = new Liquid({
    outputEscape: "escape",
    strictVariables: false,
    strictFilters: false,
    jsTruthy: true,
    cache: false,
    fs: NO_ACCESS_FS,
    // AW-5a C6 hardening follow-up (2026-07-16 audit finding, Fable): LiquidJS's own DoS knobs
    // (`memoryLimit`/`renderLimit`/`parseLimit`) had no defaults set, so an unbounded numeric range
    // (e.g. `(1..999999999)`) could allocate a large array *within* the worker's V8 heap
    // (`resourceLimits.maxOldGenerationSizeMb: 64`) before that ceiling ever triggers — a low-severity
    // sandbox bypass the process-crash fix's `worker_threads` isolation already contained (a runaway
    // render only OOM-kills its own disposable worker), but this closes it at the LiquidJS layer too,
    // as defense-in-depth ahead of ever reaching the V8-level ceiling.
    memoryLimit: 5_000_000,
    renderLimit: 5_000,
    parseLimit: 1_000_000,
    timezoneOffset: timeZone,
  });
  engine.registerTag("render_block", RENDER_BLOCK_TAG);
  return engine;
}

/** The shared cross-tier data contract (`render.ts`'s `buildTemplateRenderData`) plus the private
 * context handle the `render_block` tag reads back out of the render scope. */
function buildLiquidData(ctx: SiteRenderContext): Record<string, unknown> {
  return { ...buildTemplateRenderData(ctx), [RENDER_CTX_KEY]: ctx };
}

// Keep envelope validation local: every runtime module counts against the fresh worker's budget.
function readLiquidWorkerInput({ workerData }: { workerData: unknown }, _options = {}): SandboxRenderInput | undefined {
  if (typeof workerData === "object" && workerData !== null &&
    typeof (workerData as { source?: unknown }).source === "string" &&
    typeof (workerData as { ctx?: unknown }).ctx === "object") return workerData as SandboxRenderInput;
  return undefined;
}

/**
 * Run one sandboxed Liquid render from the worker's `workerData`, with a fresh engine per render.
 * Never touches `parentPort`, so `liquid-worker.ts` stays a thin message shim and this logic is
 * importable (and measurable) in-process.
 * @param input.workerData The structured-clone payload the sandbox sent; validated here, not trusted.
 * @returns The reply the worker posts back: rendered HTML, or a controlled error message.
 * @complexity O(n) in template size plus the render itself (bounded by the engine's DoS limits).
 */
export function runLiquidRender({ workerData }: { workerData: unknown }): SandboxRenderResult {
  const input = readLiquidWorkerInput({ workerData });
  if (!input) {
    return { ok: false, error: "liquid-worker received malformed workerData" };
  }
  const { source, ctx } = input;

  // Defensive re-check (belt-and-suspenders): `loadTheme()` already linted
  // this source at discovery time; re-lint unconditionally here in case the
  // file changed on disk since. No worker payload may bypass this boundary.
  const violations = lintLiquidTemplate({ source });
  if (violations.length > 0) {
    return { ok: false, error: `disallowed Liquid usage: ${violations.join("; ")}` };
  }

  try {
    // Each production worker serves one render; its engine owns this site's normalized zone.
    const timeZone = normalizeTimeZone({ timeZone: ctx.timeZone ?? DEFAULT_SITE_TIME_ZONE });
    const html = createLiquidEngine({ timeZone }).parseAndRenderSync(source, buildLiquidData(ctx));
    return { ok: true, html };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
