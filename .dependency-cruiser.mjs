/**
 * SPEC-022 REQ-11 — report-only import-boundary baseline (ADR-046 Research Summary's library
 * decision: `dependency-cruiser`, not a custom AST analyzer — Article I Library-First).
 *
 * `severity: "warn"` everywhere, deliberately — REQ-11 is explicit that this is non-blocking in
 * Phase 0 (no CI pipeline exists yet to make it a gate; see implementation-outline.md's "Scope
 * Adjustment Disclosed"). `npm run check:boundaries` runs this and always exits 0 for ordinary
 * rule violations (EC-05: only a genuine tool crash should look different from "zero
 * violations" — dependency-cruiser's own non-zero exit on a tool error already gives us that).
 *
 * `no-deep-imports:<module>` and its two companion rule families (below `HAND_WRITTEN_RULES`) are
 * ADR-009 Decision §1's other half — "a module's public surface is its `index.ts`; boundary lint
 * forbids deep imports" — designed and prototype-verified against committed HEAD in
 * `ADS-memory/reports/architecture/2026-08-13-boundary-lint-plan.md`. Also `severity: "warn"`,
 * for the same REQ-11 reason, AND because 18 of the 30 guarded modules have not had the
 * per-file Category 1/2/3 triage the plan doc's §3.8 gives the other 12 — see that doc before
 * promoting any one of these past `warn`.
 */
import { readFileSync } from "node:fs";

const HAND_WRITTEN_RULES = [
    {
      // Added 2026-08-28 — this repo had NO circular-dependency rule at all until now (confirmed by
      // direct read of this file's prior contents plus a grep for "circular"/"no-circular": neither
      // disabled nor set to `info`, simply never written). A same-session verification pass found 5
      // strongly-connected components, cross-checked three ways (a DFS-equivalent count landed on 32,
      // dependency-cruiser's own `no-circular` on 35, madge on 7 — different units counted, same 5
      // SCCs underneath): `assistant/index.ts` <-> 26 features' own `tool-registrations.ts` (closed by
      // a byte-identical `import type { ToolContributor } from "#src/assistant/index"` per feature); a
      // 4-file render/sandbox cluster closing on `import type { SiteRenderContext }`; a barrel loop
      // between `features/media/index.ts` <-> `bootstrap.ts`; `features/theme/theme.ts` <->
      // `theme-files.ts`; and `server/runtime/composition/deps.ts` / `app.ts` /
      // `deployment-overview.ts`. Until 2026-09-16 that last one closed via a DELIBERATE
      // `require("./app.js")` workaround in `deps.ts` (a static import there would have made the
      // already-real `app.ts` -> `deps.ts` edge mutual, and `app.ts`'s module body used to end with
      // an eager `export const app = createApp()` that a static circular import would have run as a
      // load-time side effect). As of 2026-09-16 (t91 F4.1-A) it closes via a STATIC `deps.ts` ->
      // `app.ts` import instead: the eager export is gone, and neither module's top level uses the
      // other's exports (`deps.ts`'s top level declares only functions), so the static edge carries
      // none of the load-time hazard the old comment warned about. This rule still WILL flag that
      // edge — correctly, the cycle itself is unchanged, only how it is closed. It is accepted, not
      // fixed; dissolving it for real means moving `deps.ts`'s path resolvers into a leaf module
      // (recorded as a follow-up, not planned — see the F4.1-A plan's rejected option (e)).
      //
      // Type-only handling — INVESTIGATED AND REJECTED, not left untried: the first framing of the
      // above 5 SCCs (from this session's own earlier discussion) was "2 are type-only, zero runtime
      // cost, exclude them via `to.dependencyTypesNot: ["type-only"]`" — the same idiom
      // `only-composition-constructs-concrete-adapters` and `domain-no-direct-assistant-tool-
      // registration` (both below) already use to exempt `import type` edges from THEIR rules. Tried
      // it here (`to: { circular: true, dependencyTypesNot: ["type-only"] }`) and it does not do what
      // that framing assumed. Verified two ways:
      //   1. Source read (`node_modules/dependency-cruiser/src/analyze/derive/circular.mjs`):
      //      `circular: true` is computed by `IndexedModuleGraph.getCycle()` over the COMPLETE,
      //      type-inclusive dependency graph, before any rule's `to` filter ever runs. A rule's
      //      `dependencyTypesNot` only filters which of the graph's already-computed circular EDGES
      //      get reported — it cannot remove a type-only edge from cycle detection itself, unlike the
      //      other two rules' use of the same option, which police a single edge's own nature
      //      (construction/registration), not graph reachability.
      //   2. Empirical trace: with the filter applied, reported rows dropped from 35 to 10 — but
      //      tracing each of those 10 by hand (reading the actual import statements on every hop)
      //      found only 4 are cycles that survive TypeScript's erasure of `import type`: the
      //      deps.ts/app.ts/deployment-overview.ts family and theme.ts/theme-files.ts and
      //      media/index.ts/bootstrap.ts (all-value-edge loops). The other 6 — the sandbox cluster and
      //      every assistant/tool-registrations-family row — are NOT real runtime cycles at all (each
      //      one's loop closes only through a type-only edge sitting elsewhere in the same chain,
      //      e.g. `tool-contribution-registry.ts` imports nothing but types and so cannot be part of
      //      any runtime cycle) — they were still reported only because the SPECIFIC edge printed on
      //      that row happened itself to be a value import, which `dependencyTypesNot` cannot
      //      distinguish from "this edge's cycle survives erasure." A filter that both misses real
      //      noise and doesn't reliably suppress the cycles it was meant to exempt is worse than no
      //      filter — it would misrepresent the data, the same reason `feature-no-server-or-framework-
      //      imports` above already rejected a similar `dependencyTypesNot`-on-a-reachability-style-
      //      rule idea as "hiding the problem, not fixing it."
      // Decision: ship the CANONICAL, unmodified `no-circular` shape — identical to dependency-
      // cruiser's own bundled preset at `node_modules/dependency-cruiser/configs/rules/no-circular.cjs`
      // (`from: {}, to: { circular: true }`, no type filtering) — so every reported violation is an
      // accurate graph fact, and a future reader can do the same per-edge erasure trace above rather
      // than trust a filter that silently drops some real signal and keeps some false signal.
      //
      // Severity is `warn`, not `error`, deliberately not following the promoted hand-written rules
      // elsewhere in this file (e.g. `contracts-no-server-or-app-imports`, `feature-no-server-or-
      // framework-imports`, `domain-no-direct-assistant-tool-registration`) that sit at `error`. Every
      // one of those earned `error` the same way as the generated
      // rules: violations were triaged file-by-file and driven to 0 BEFORE promotion, so `error` there
      // means "known-clean, any new hit is a real regression." This rule starts life with 35 known,
      // un-triaged violations across the 5 SCCs above, and this task is explicitly scoped NOT to fix
      // any of them — `deps.ts`/`app.ts` is load-bearing, the rest are out of scope. Shipping this at
      // `error` would misrepresent it as already-triaged-clean and would make `deps.ts`'s documented,
      // intentional workaround look like a build-breaking regression on every run. `warn` matches this
      // file's own REQ-11 Phase 0 rationale at its top (no CI gate exists yet to make any of this
      // blocking) and the 82 other `warn`-level violations already accepted here; promote to `error`
      // only after each SCC gets the same per-cycle triage `no-deep-imports` modules get before their
      // own promotion.
      //
      // New baseline after this rule (verified via `npm run check:boundaries`): 125 total (8 errors,
      // 117 warnings) — was 90 (8 errors, 82 warnings). All 35 new violations are this rule, all at
      // `warn`; the error count is unchanged.
      name: "no-circular",
      severity: "warn",
      comment:
        "This dependency is part of a circular relationship. Revise with dependency inversion or a " +
        "narrower shared module. See this rule's own header comment above for the verified 5-SCC " +
        "baseline, why a type-only exemption was tried and rejected, and why the " +
        "apps/website/src/server/runtime/composition/deps.ts <-> app.ts cycle is currently accepted.",
      from: {},
      to: { circular: true },
    },
    {
      // Promoted to `error` (2026-08-13 features-post-deep-import-trace.md Job 2): the last 2 real
      // violations (`core/commands/appliers.ts` -> `features/post/index.ts`/`features/settings/
      // index.ts`) were the two concrete post reverters, moved to `features/post/reverters.ts` —
      // adapter code, not core. The `pathNot` test-file exclusion below was a ready-to-apply
      // recommendation from `2026-08-13-boundary-lint-plan.md` §1.3, not yet landed until now: all
      // 21 remaining violations are contract/integration tests instantiating a concrete adapter
      // (`db/sqlite/*`, `db/postgres/db-ops-adapter.ts`, or — post Job 2 — the post reverters via
      // `features/post/index.ts`) to exercise a real implementation against its port contract,
      // which the plan doc's own reasoning treats as orthogonal to this rule's production-layering
      // concern (§1.3: "you cannot write a contract test without a concrete implementation").
      // Renamed from `core-no-server-or-app-imports` and widened from `^apps/website/src/core` to all of
      // `^apps/website/src/contracts` (2026-08-27, src/ phase 3): `core` moved to `contracts/core` and
      // `headless` joined it as `contracts/headless`, so the rule now names the bucket rather than
      // one member of it. Widening was safe in one step for the same reason
      // `feature-no-server-or-framework-imports`'s 2026-08-27 widening was: the production edge
      // count out of the newly-covered area was already ZERO — `headless/` is DTO types only
      // (measured across all of src: it has no outgoing intra-src import edge at all, production
      // or test). This closes a gap; it does not ratchet a live violation into existence.
      name: "contracts-no-server-or-app-imports",
      severity: "error",
      comment: "apps/website/src/contracts/** may not import apps/website/src/server/**, apps/**, feature slices, or concrete infrastructure adapters.",
      from: { path: "^apps/website/src/contracts", pathNot: ".*/__tests__/.*" },
      to: { path: "^(apps/website/src/server|apps/(?!website/)|apps/website/src/features|apps/website/src/platform/db)" },
    },
    {
      // Investigated widening `from` to also cover `assistant`/`widgets`/`export` (2026-08-19,
      // architecture step 2) — REJECTED after review. `apps/website/src/assistant/a2ui-actions-route.ts` and
      // `mcp-ui-tool-calls-route.ts` are genuine Express ROUTE files (assistant owns its own
      // daemon-server HTTP surface); widening this rule there would flag legitimate route-layer
      // code as a feature/domain violation, not close a real one. Left scoped to `^apps/website/src/features`;
      // do not retry the widening without a design for carving assistant's own route files out
      // first. See `ADS-memory/reports/2026-08-19-architecture-step2-boundary-closure.md` for the
      // full 50-violation count this widening surfaced when tried, for context if revisited.
      //
      // Also investigated and REJECTED (2026-08-19, same pass): `dependencyTypesNot: ["type-only"]`
      // on `to`, to exempt `import type { RouteDeps }` edges the way `only-composition-constructs-
      // concrete-adapters` exempts type-only `apps/website/src/platform/db` edges below. That precedent does not transfer:
      // the adapters rule polices RUNTIME CONSTRUCTION (a type-only edge cannot construct anything),
      // but this rule is a "knows-about" boundary — `features/source-control`/`features/deployments`
      // cannot be lifted, tested, or reasoned about independently while they NAME `RouteDeps` by
      // type, even via `import type`. This was tried anyway for one session (widened `from` +
      // `dependencyTypesNot`, landing at 0 violations by definition rather than by closing the
      // coupling) and reverted — the owner rejected it as hiding the problem, not fixing it.
      //
      // Closed for real 2026-08-20 (architecture step 2, continued): narrowed the 6 production files
      // that named `RouteDeps` (`features/source-control/{commit-site.ts,tool-registrations.ts}`,
      // `features/deployments/{tool-registrations.ts,publish-agent-tools.ts,
      // static-publish/adapter.ts}`, plus `StaticPublishToolDeps`'s own `extends RouteDeps`) to
      // domain-owned port types, none of them naming `RouteDeps` any longer. The one real blocker —
      // `commitSiteToSourceControl`/`publishStaticSite` need the FULL `RouteDeps` bag to run a real
      // `exportSite` pass, and `RouteDeps.runExportSite`'s contravariant parameter makes a narrower
      // `ExportEngine<T>` declaration impossible on its own (verified, not assumed) — is solved by a
      // NEW `RouteDeps.exportSiteBound` field (`server/routes/types.ts`): a pre-bound export call,
      // closed over the full `RouteDeps` once at the composition root (`server/runtime/composition/app.ts`'s
      // `createRouteDeps()`/`server/runtime/composition/deps.ts`'s `createSiteRouteDeps()`), so each narrow domain type
      // only ever has to describe `{outputDir; clean?; basePath?}` — never `routeDeps` itself.
      // `features/deployments/export-run.ts` needed NO changes: its own `ExportEngine<TRouteDeps>`
      // was already generic and never named `RouteDeps` — it was already the target shape this whole
      // fix aims every other call site at. Production violations verified at 0 under the reverted,
      // un-widened `from`/`to` below — promoted to `error` on that basis, not by exempting a category.
      // Widened 2026-08-27, from `apps/website/src/server/routes` to ALL of `apps/website/src/server`, and renamed to match
      // (`feature-no-express-or-admin-imports` -> `feature-no-server-or-framework-imports`) — the
      // old name described the old `to`. `apps/website/src/features/INFO.md` has always said "Features should not
      // import server/framework code", full stop; the rule only ever policed the `routes/` third of
      // that, so an edge into `server/runtime/composition/app.ts`, `server/runtime/composition/deps.ts`, `server/http/**` or
      // `server/modules/**` was unpoliced. Widening was safe to do in one step rather than
      // incrementally because the production edge count into the newly-covered area was already
      // ZERO — measured from dependency-cruiser's own module graph across all 33 slices, including
      // the six moved under `apps/website/src/features/` earlier the same day, before the change and re-verified
      // at 0 after it. This closes a gap; it does not ratchet a live violation into existence.
      //
      // Note what this is NOT: an earlier session (2026-08-19) measured "61 features -> server
      // calls" from a code-knowledge-graph and that number drove a planned remediation. It is an
      // indexer artifact — 60 of the 61 bind an ordinary `readFileSync`/`existsSync`/`dirname` call
      // anywhere under `apps/website/src/features/` to the same-named properties of the stub fs object in
      // `apps/website/src/server/http/site/liquid-worker.ts` (lines 46-54; that stub now lives in `server/inbound/public-http/http/site/liquid-render.ts`), and the 61st points the wrong way
      // (`features/database/migrate-forward/execute.ts` DECLARES an injected `gatewayExecute`
      // parameter that `server/inbound/admin-http/routes/taxonomy/merge-term.ts` SUPPLIES — the server passing
      // the feature what it needs, i.e. the fix, not the violation). Import-level ground truth was
      // 0 the whole time. Do not re-derive a remediation backlog from that number.
      //
      // The two real production violations that did exist were both `import type { Express }` in
      // `features/site-inspection/{deps,published-page}.ts`, fixed in the same commit by typing the
      // port as Node's `RequestListener` — which is all `fetchPublishedPage` ever did with it.
      name: "feature-no-server-or-framework-imports",
      severity: "error",
      comment: "Feature/domain code may not import Express, anything under apps/website/src/server/**, or admin-app code — including a type-only `RouteDeps`/route-handler-type edge, which is still a real \"knows-about\" coupling for this rule's purpose (contrast only-composition-constructs-concrete-adapters below, which polices runtime construction and so DOES exempt type-only edges). __tests__/ integration tests that construct a real Express app/RouteDeps fixture to exercise route or tool wiring end-to-end are exempted.",
      from: { path: "^apps/website/src/features", pathNot: ".*/__tests__/.*" },
      to: { path: "^(node_modules/express|apps/website/src/server|apps/admin)" },
    },
    {
      name: "only-composition-constructs-concrete-adapters",
      severity: "warn",
      // This rule polices RUNTIME construction of a concrete `apps/website/src/platform/db` adapter from feature code, not
      // type contracts — `dependencyTypesNot: ["type-only"]` below (same mechanism the
      // `no-deep-value-imports-from-db-sqlite` rule family uses, for the identical reason) excludes
      // `import type` edges, e.g. a feature importing `db/drift`'s `DriftStatus`/`SchemaSnapshot`
      // types for its own port surface. A `type`-only import cannot construct a concrete adapter, so
      // flagging it here was a false positive (`database/adapter.sqlite.ts`, 2026-08-17 — its own
      // header documents that the concrete adapter itself already moved to `db/sqlite/`, leaving only
      // the port + types behind under a name kept for import-path stability).
      comment: "Only bootstrap/composition modules (server/deps.ts, server/app.ts, index.ts) may select production implementations directly.",
      // `repo.*` was the only adapter filename convention when this rule was written. Posts' search
      // index (`features/post/search-index.{sqlite,memory}.ts`) is the same category of file — a
      // concrete storage adapter behind a port — under a different name, because it backs
      // `PostSearchPort` rather than `PostRepoPort`. Exempted by name for the same reason `repo.*`
      // is, not as a loosening: everything else under `apps/website/src/features` still may not reach `apps/website/src/platform/db`.
      // `html-document-store.{sqlite,memory}.ts` (Pages' `HtmlDocumentStore` port, 2026-08-17) is the
      // same category again — a real adapter (`html-document-store.sqlite.ts` value-imports the
      // `posts` drizzle table) renamed to carry the `.sqlite.ts` marker rather than special-cased by
      // literal filename, so the exemption keeps meaning what it says: only a file whose OWN name
      // honestly discloses "concrete adapter" is exempt from this rule.
      //
      // `.*/__tests__/.*` (2026-08-17): the remaining 22 warnings this rule produced were all
      // `__tests__/**` files spinning up a real `db/sqlite/content-db.ts`/`db/schema.sqlite.ts` to exercise
      // a genuine SQLite-backed integration/contract test — precisely what an integration test is
      // for, and the same reasoning `core-no-server-or-app-imports` above already applies via the
      // identical `.*/__tests__/.*` pattern (reused verbatim here rather than a new one, per that
      // rule's own comment: "contract/integration test needs the real concrete internals"). Scoped to
      // the `__tests__/` DIRECTORY segment specifically, not "any filename containing the word
      // test" — a production file named e.g. `*.test-helpers.ts` outside a `__tests__/` directory is
      // still fenced. This is a legitimacy fix, not a loosening: it stops this rule from double-
      // counting known-legitimate integration tests so its remaining signal is real, which is also a
      // precondition for ever promoting it past `warn`.
      from: { path: "^apps/website/src/features", pathNot: ["^apps/website/src/features/.*/((repo|search-index|html-document-store)\\.(sqlite|memory)|repo|repo\\.rows)\\.ts$", ".*/__tests__/.*"] },
      to: { path: "^apps/website/src/platform/db", dependencyTypesNot: ["type-only"] },
    },
    {
      // `from.pathNot: ".*/__tests__/.*"` (2026-08-18, never-investigated-rule triage): the one
      // remaining violation is `read-template.unit.test.ts` importing `server/seed.ts`'s
      // `seededWorkspace`/`seededPosts`/`seededPresentation` — REQ-02's own binding rule is that
      // `readTemplate("starter")`'s seed content is byte-equivalent to server/seed.ts's CURRENT
      // live output, verified by direct deep-equality against the live export rather than a
      // hand-copied fixture "so it can never silently drift" (see the test file's own header).
      // That is a genuine cross-boundary anti-drift check, not a production dependency — INV-06
      // (site-dir stays CLI/Express-agnostic so a future non-CLI host, ADR-011, can reuse it) is
      // about PRODUCTION code; grep confirms this is the ONLY server/cli/express import anywhere
      // under apps/website/src/platform/site-dir/, and it is confined to __tests__/. Same "contract/integration test
      // needs the real concrete internals" reasoning `core-no-server-or-app-imports` and
      // `only-composition-constructs-concrete-adapters` (both above) already accept via the
      // identical `.*/__tests__/.*` pattern — reused verbatim, not a new exemption shape.
      name: "site-dir-no-server-express-or-cli-imports",
      severity: "warn",
      comment: "SPEC-003 (ADR-PIPE-003) — apps/website/src/platform/site-dir/** is the install-dir domain and must stay CLI/Express-agnostic (INV-06) so a future non-CLI caller (the desktop host, ADR-011) can reuse it directly.",
      from: { path: "^apps/website/src/platform/site-dir", pathNot: ".*/__tests__/.*" },
      to: { path: "^(apps/website/src/server|apps/website/src/cli|node_modules/express)" },
    },
    {
      name: "cli-no-direct-drizzle-imports",
      severity: "warn",
      comment: "SPEC-003 (ADR-PIPE-003) — apps/website/src/cli/** dispatches to site-dir/server only; it never touches Drizzle or the schema module directly.",
      from: { path: "^apps/website/src/cli" },
      to: { path: "^(drizzle-orm|apps/website/src/platform/db/schema\\.sqlite\\.ts)" },
    },
    {
      name: "plugin-loading-internals-confined-to-plugin-runtime",
      severity: "warn",
      comment:
        "SPEC-005 (ADR-005-ARCH Enforcement) — Node's module-customization/loader internals ('node:module' for module.register(), 'node:vm', and the SDK-resolution boot hook) are plugin-loading internals. Only apps/website/src/features/plugin-runtime/** and the one boot module that registers the resolver (apps/website/src/server/runtime/boot/plugin-sdk-resolver.ts, CIC U-002) may reach them; everything else consumes plugins through plugin-runtime's own exports. Keeps the in-process ESM loader a single auditable surface — ADR-024 Tier-3 (first-party/explicitly-sideloaded code), NOT an isolated sandbox.",
      from: {
        path: "^apps/website/src",
        // Exempt: plugin-runtime itself; the resolver module and its own certified suite; and
        // apps/website/src/index.ts, which CIC U-002-B1 REQUIRES to call registerPluginSdkResolver() during
        // boot before any route is reachable — that call site is the constraint, not a breach.
        pathNot:
          "^(apps/website/src/features/plugin-runtime|apps/website/src/server/runtime/boot/plugin-sdk-resolver\\.ts|apps/website/src/server/runtime/boot/__tests__|apps/website/src/index\\.ts$)",
      },
      to: { path: "^(node:module|node:vm|apps/website/src/server/runtime/boot/plugin-sdk-resolver\\.ts)$" },
    },
    {
      // Phase 0 restructure (2026-08-27, ADS-memory consensus report
      // 2026-08-27-tovu-apps-website-restructure-consensus-report.md — Final Recommendation, Phase 0
      // item 2). Before this, 27 domain/feature files each called `registerToolContributor` (`#src/
      // assistant/index`) directly, inside their own `contribute<Domain>Tools()` function — a
      // domain-to-assistant VALUE edge for the sole purpose of self-registering. Inverted:
      // `contribute<Domain>Tools()` now RETURNS a `ToolContributor`, and only `server/
      // tool-catalog-manifest.ts`'s `installFirstPartyToolContributors()` calls
      // `registerToolContributor` on the result. `dependencyTypesNot: ["type-only"]` on `to` exempts
      // the `import type { ToolContributor }` every converted contributor still needs to type its own
      // return value — a type-only edge cannot call anything, same reasoning
      // `only-composition-constructs-concrete-adapters` above already uses for the identical
      // exemption shape. `apps/website/src/features/plugins/supabase-mcp/supabase-mcp-plugin.ts` is exempted by
      // name: it value-imports `FEDERATED_CONNECTION_DEFAULTS`/`isFederationEnabled`/
      // `parseAllowedToolNames` from the SAME barrel, but that is the deliberate MCP-federation-preset
      // seam `assistant/index.ts`'s own "E — External MCP Federation" section documents as "the
      // designed extension point, not a leak" — a different concern than the tool-contribution-
      // registry edge this rule polices, and dependency-cruiser cannot distinguish two named imports
      // through the same barrel file by import-path alone.
      //
      // Verified to fire, not assumed: planted `import { registerToolContributor } from
      // "#src/assistant/index"; registerToolContributor({domain: "probe", build: () => [], risk: new
      // Map()});` back into `apps/website/src/features/taxonomy/tool-registrations.ts`, ran `npm run
      // check:boundaries`, confirmed exactly one new `error` naming this rule and that file, then
      // reverted the probe and re-ran to confirm a clean return to the pre-probe violation count.
      //
      // `apps/website/src/features/external-mcp/tool-registrations.ts` (2026-09-07, wiring the
      // `external_mcp_*` catalog) is exempted by name for the same reasoning as
      // `supabase-mcp-plugin.ts` above, verified the same way (planted, confirmed exactly one new
      // `error` naming this rule, reverted): it value-imports `saveExternalMcpServer`/
      // `listExternalMcpServerViews`/`readEnabledExternalMcpConfigs`/`ExternalMcpValidationError`/
      // `ExternalMcpSecretStoreUnconfiguredError` from the SAME `#src/assistant/index` barrel
      // `server/inbound/admin-http/routes/external-mcp/{put,probe}.ts` already use for the identical
      // operations (`features/external-mcp/deps.ts`'s own header names this seam explicitly) — never
      // `registerToolContributor` itself, which this file does not call anywhere.
      //
      // `apps/website/src/features/agent-plugins/federate-mcp.ts` (2026-09-10, plugin-declared MCP
      // servers auto-wired into the same external-MCP store on activation) is exempted by name for
      // the identical reasoning, verified the identical way (planted the file with this import, ran
      // `npm run check:boundaries`, confirmed exactly one new `error` naming this rule and this file
      // — `apps/website/src/features/agent-plugins/federate-mcp.ts →
      // apps/website/src/assistant/index.ts` — then added this exemption and re-ran to confirm the
      // error count dropped by exactly one with nothing else changing): it value-imports
      // `saveExternalMcpServer`/`ExternalMcpStoreDeps`/`SaveExternalMcpServerInput` from the SAME
      // barrel, for the same operation, never `registerToolContributor`.
      //
      // `from` narrowed to just `^apps/website/src/features` (2026-08-27, Phase 1 domain-layer consolidation):
      // the seven other top-level alternatives it originally listed (analytics, identity, media,
      // navigation, origin, seo, widgets) each moved to `apps/website/src/features/<name>` one at a time this
      // same session, so `^apps/website/src/features` alone already covers every one of them — the old literal
      // names had gone stale (matching nothing) but stayed harmless only because `features` was
      // already in the alternation. Left as dead alternatives they'd have been exactly the kind of
      // silently-stale path string this file's own header warns a rename can produce; removed once
      // confirmed redundant, not left as a landmine for the next person to trust literally.
      name: "domain-no-direct-assistant-tool-registration",
      severity: "error",
      comment:
        "Domain/feature modules may not call assistant's tool-contribution registry (registerToolContributor and friends) directly — only server/tool-catalog-manifest.ts's composition root may. A type-only import of ToolContributor to type a contribute<Domain>Tools() return value is fine and exempted.",
      from: {
        path: "^apps/website/src/features",
        pathNot: [
          ".*/__tests__/.*",
          "^apps/website/src/features/plugins/supabase-mcp/supabase-mcp-plugin\\.ts$",
          "^apps/website/src/features/external-mcp/tool-registrations\\.ts$",
          "^apps/website/src/features/agent-plugins/federate-mcp\\.ts$",
          // Moved here from server/runtime/services (2026-11 moves/r2-b): the probe binds Tovu's HTTP MCP
          // session (`connectMcpHttpSession`), a connection helper rather than a tool registration.
          // The probe body moved to `@jini-ai/mcp/external/external-mcp-probe` (w3-U); that binding now
          // lives in the feature's host-copy module, so the exemption follows it.
          "^apps/website/src/features/external-mcp/external-mcp-host-copy\\.ts$",
        ],
      },
      to: {
        path: "^apps/website/src/assistant",
        pathNot: "^apps/website/src/assistant/mcp-services\\.ts$",
        dependencyTypesNot: ["type-only"],
      },
    },
];

// ---------------------------------------------------------------------------------------------
// no-deep-imports:<module> — ADR-009 Decision §1. Generated, not hand-written, because it's the
// same three-rule shape repeated once per guarded module (30 modules × 3 rules = 90 rules) — see
// ADS-memory/reports/architecture/2026-08-13-boundary-lint-plan.md §3 for the full design
// reasoning. Every exemption below is sourced from that document's evidence, not invented here.
// ---------------------------------------------------------------------------------------------

// Only modules with a committed `index.ts` are guarded — a module without a door has no door to
// bypass. `apps/website/src/index.ts`, `apps/website/src/contracts/core/index.ts`, `apps/website/src/features/index.ts` are excluded on purpose:
// they're pure re-export aggregators (verified by reading them), not domain modules with private
// internals of their own — guarding them would make a legitimate deep-but-nested door (e.g.
// `features/post/index.ts`, reached via `from "../../features/post"`) look like a violation of
// the umbrella. `widgets` and `features/recovery` are excluded too, deliberately: both have real,
// large internals and no `index.ts`, and the plan doc's source trace
// (`2026-08-13-api-surface-trace-B.md`) read every file in both and found no barrel to bypass
// would be real narrowing — adding one and redirecting importers would relabel the same
// commitment under one path, the exact anti-goal the plan doc's own dispatch ruled out.
// `features/agent-plugins` (13 files) is excluded for the identical reason, checked independently
// (2026-09-03; not part of trace-B's original 4-module scope, same test applied): no existing
// `index.ts` to bypass, and only 5 of its 13 files are reached from outside the module —
// `layout.ts`, `resolve-agent-plugin-refs.ts`, `tool-registrations.ts`, `seed-bundled.ts`, and
// `install.ts` (type-only) — each pulled by a different subset of 4 distinct external files across
// 3 modules (`server/runtime/boot/bootstrap.ts`; `server/inbound/assistant/plugin-prompt-prefix.ts`
// and `server/inbound/assistant/agent-daemon-server.ts`; `features/plugin-runtime/
// tool-registrations.ts`). Same Category-3 shape as `widgets`/`recovery`: legitimate direct access
// to distinct capabilities, not a bypassed door. A barrel re-exporting all 5 would still leave
// every one of those files reachable, just under one more path — relabeling, not narrowing.
const GUARDED_MODULES = [
  "features/analytics",
  "assistant",
  "features/comments",
  "contracts/core/commands",
  "contracts/core/events",
  "features/commerce",
  "features/content-types",
  "features/deployments",
  "features/entries",
  "features/pages",
  "features/post",
  "features/presentation",
  "features/settings",
  "features/taxonomy",
  "features/theme",
  "features/workspace",
  "features/forms",
  "contracts/headless",
  "platform/http",
  "platform/mail",
  "features/media",
  "features/members",
  "features/navigation",
  "features/newsletter",
  "features/origin",
  "features/redirects",
  "platform/routing",
  "features/seo",
  "platform/site-dir",
  // Renamed from "integrations" (2026-08-17), then re-pathed from `webhooks` when the six
  // misplaced feature slices moved under `apps/website/src/features/` (2026-08-27) — the folder is
  // `apps/website/src/features/webhooks/` now. The rule name is derived from this string, so leaving a stale
  // value here would silently retire the module's ~48 no-deep-imports warnings without a single
  // one being fixed. Same hazard applies to the five sibling slices moved in that pass
  // (`features/{comments,forms,members,newsletter,redirects}` above): the post-move violation
  // total was re-measured at 92 (10 errors, 82 warnings) — identical to the pre-move total, and
  // identical per rule — which is the evidence that the rename carried the rules rather than
  // dropping them.
  "features/webhooks",
  "features/widgets/resolvers",
];

// Composition roots select concrete implementations directly by design — the same set
// "only-composition-constructs-concrete-adapters" above already names ("Only bootstrap/
// composition modules ... may select production implementations directly"). `cli/commands/
// {serve,init,introspect}.ts` are a second, independent composition root for the CLI process,
// same role as `server`'s two files for the HTTP process (confirmed: `cli/commands/serve.ts`'s
// own docblock names this explicitly; see plan doc §3 / trace-A's site-dir section).
// `export.ts` joined 2026-08-18 (no-deep-imports:site-dir triage) — it is architecturally
// identical to `serve.ts`: both call `createSiteRouteDeps` (`server/runtime/composition/deps.ts`) and reach
// `site-dir/boot-site-dir.ts`'s `bootSiteDir` + `@jini-ai/platform/fs`'s
// `resolveDirectoryTarget` directly to assemble the same boot composition, minus the
// `app.listen` half (the exporter crawls the app instead of serving it).
// `deps.ts`/`app.ts` re-pathed 2026-08-27 (apps/website restructure Phase 1 step 6): both moved to
// `apps/website/src/server/runtime/composition/` — leaving the old literal here would have silently dropped
// their composition-root privileges (every module they legitimately reach directly would newly
// flag as a `no-deep-imports` violation) rather than tracking the move.
const COMPOSITION_ROOTS = [
  "^apps/website/src/index\\.ts$",
  // app/deps now delegate wiring to modules and helpers in this directory. Keep inbound
  // handlers and runtime lifecycle code outside this composition-only exemption.
  "^apps/website/src/server/runtime/composition/",
  // `adopt.ts` joined 2026-09-06 for the identical reason `export.ts` did: it is one more CLI
  // composition root of the same shape, reaching `site-dir/repair-site.ts`'s
  // `repairSite`/`planRepairSite`/`classifySiteMarkers`
  // directly — the same boot-only files `init.ts`/`serve.ts` already reach past the barrel, which
  // deliberately does not re-export them (see `site-dir/index.ts`'s own header).
  // `serve-listen.ts` is the `app.listen` half split out of `serve.ts` (2026-11: serveBootedSite under 50
  // lines), so it keeps `serve.ts`'s composition-root reach into `site-dir/boot-site-dir.ts` and `schema-guard.ts`.
  // `storage-report.ts` (P11 ST-16) is one more CLI composition root of `adopt.ts`'s shape: its
  // `runStorageReportCli` binds the boot-only `site-databases.ts` (always called with
  // `reserveIdentity: false`) directly, because the barrel deliberately does not re-export it.
  // `storage-maintenance.ts` (P11 ST-16 clean) binds the same resolver plus the serving root's retention policies.
  "^apps/website/src/cli/commands/(serve|serve-listen|init|introspect|export|adopt|storage-report|storage-maintenance)\\.ts$",
];

// Tests need concrete internals to exercise implementations. Match the architecture checker's
// __tests__ / .test. / .spec. scope, including colocated tests, without exempting test-helpers.ts.
const TEST_FILES = "(^|/)__tests__/|\\.(test|spec)\\.";

// db/sqlite adapters implement other modules' port interfaces by definition (ports-and-adapters).
// They legitimately need the port TYPE from wherever it's declared, even when that declaration
// isn't exported through the module's general-purpose barrel — but never a runtime VALUE, which
// would be reaching for behavior instead of a contract. Confirmed both independently and by
// `2026-08-13-api-surface-trace-assistant.md` §3.2: "the textbook-correct hexagonal direction:
// the consumer of a port defines its shape; the adapter imports that shape to implement it."
const DB_SQLITE = "^apps/website/src/platform/db/sqlite";

// CODEBASE-WIDE SEAM: every domain module's own tool-registrations.ts/agent-tools.ts is a second,
// deliberate public surface. `assistant/tool-registrations.ts` imports ALL 22 domains this way
// (confirmed by reading it directly), and `features/taxonomy/index.ts`'s own header names it
// explicitly: "tool-registrations.ts ... is the seam assistant/tool-registrations.ts reaches
// uniformly across domains." All three 2026-08-13 trace reports confirm the same for their own
// modules. Production registrar: restricted to the seam files only. Its own contract tests
// (`assistant/__tests__/tool-registrations.*.test.ts`) get full access to their target module —
// the same "contract/integration test needs the real concrete internals" pattern the hand-written
// rules above already accept, evidenced by `tool-registrations.comments.test.ts` reaching
// `comments/{hooks,repo.memory,settings,types,write-service}.ts` to build realistic fixtures.
// 2026-08-17: the Stage 2 registry rollout MOVED this seam's caller. Domains no longer sit in
// `assistant/tool-registrations.ts`'s static `DOMAIN_SLICES` array (which is now empty save two
// env-gated demo stubs); each domain instead calls `registerToolContributor` itself, and
// `server/runtime/composition/tool-catalog-manifest.ts`'s `installFirstPartyToolContributors()` imports all 25
// `contribute<Domain>Tools` functions at boot. That made the production registrar a second seam
// caller. It was not added here at the time, so all 25 conversions came through an UNREGISTERED
// door: 19 violations (18 `warn`, plus 1 `error` for `features/post`, the one module promoted in
// the generated error rules). Registered narrowly here rather than by adding the file to
// `COMPOSITION_ROOTS` — a composition-root entry grants blanket access to every module's
// internals, whereas the seam entry is re-policed by
// `no-non-seam-deep-imports-from-tool-registration-caller` below and so still allows ONLY the
// seam files. Same reasoning as `TOOL_REGISTRATION_TEST_FROM_EXTRA`'s name list: bless what was
// reviewed, not a broader shape that would quietly bless more.
// `server/tool-catalog-manifest` re-pathed 2026-08-27 (apps/website restructure Phase 1 step 6):
// the file moved to `apps/website/src/server/runtime/composition/tool-catalog-manifest.ts` — leaving the old
// literal here would have silently un-registered the seam caller rather than tracking the move.
const TOOL_REGISTRATION_SEAM_FROM =
  "^apps/website/src/(assistant/tool-registrations|server/runtime/composition/tool-catalog-manifest)\\.ts$";
// `publish-agent-tools.ts` is `static-publish`'s tool-registration seam under a non-conforming
// name — the `-` before `agent-tools` defeats the `(^|/)` anchor, so it needs naming explicitly.
// Exempted by name for the same reason `search-index.*` is in
// `only-composition-constructs-concrete-adapters` above: same category of file, different
// filename convention. Not a loosening — everything else in the module stays fenced.
const TOOL_REGISTRATION_SEAM_TO =
  "(^|/)(tool-registrations|agent-tools|publish-agent-tools)\\.ts$";
const TOOL_REGISTRATION_TEST_FROM = "^apps/website/src/assistant/__tests__/tool-registrations\\..+\\.test\\.ts$";

// Three more assistant test files do the identical job as the naming-convention match above (build
// fixtures against a domain's real tool-registrations.ts/agent-tools.ts seam rather than a synthetic
// stand-in) but don't follow the `tool-registrations.<module>.test.ts` name —
// `2026-08-13-features-post-deep-import-trace.md` Job 1 Category 3 verified each individually:
// `byok-provider-turn.test.ts` is the regression test for the 2026-08-04 Gemini BYOK schema bug and
// needs `features/post/agent-tools.ts`'s real recursive schema, not a fixture; the two
// `mcp-ui-tool-calls-route.*.test.ts` files are route integration tests needing `buildPostRegistrations`
// wired for real. Listed by name rather than folded into `TOOL_REGISTRATION_TEST_FROM`'s regex:
// broadening that regex to match any `assistant/__tests__/*.test.ts` would also stop enforcing the
// naming discipline for every future assistant test file, not just these three already-audited ones —
// a name list that only blesses what was actually reviewed is more honest than a regex that would
// quietly bless more than intended.
// `tool-contribution-registry.test.ts` (2026-08-18 no-deep-imports:comments triage) is the same
// shape again: it imports `commentsAgentToolCatalog` from `comments/agent-tools.ts` and dynamically
// imports `contributeCommentsTools` from `comments/tool-registrations.ts` to verify one domain's
// real registration output end-to-end (the rest of the file drives all 25 domains generically via
// `installFirstPartyToolContributors()`, which is not itself a deep import of any one module).
// `mcp-ui-tool-calls-route.media-trash-asset.integration.test.ts` (2026-09-08, delete-confirmation
// build verification — ADS-memory/reports/2026-09-08-delete-confirmation-build.md) is the identical
// shape as the two `mcp-ui-tool-calls-route.*.test.ts` files above: a route integration test that
// needs `buildMediaRegistrationsForTovu` (`features/media/tool-registrations.ts`) wired for real, to
// prove `media_trash_asset`'s confirm/cancel click actually reaches the MCP-UI redemption allowlist
// — the exact hop that shipped broken for one commit (missing from `MCP_UI_REDEEMABLE_TOOL_IDS`)
// with every handler-level test still green, because none of them go through this route either.
// `mcp-ui-tool-calls-route.delete-confirmation-family.integration.test.ts` (2026-09-08, same build)
// is the SAME shape again, one file covering the five sibling tools `media_trash_asset` shipped
// alongside (`comments_trash_comment`/`widgets_trash_instance`/`theme_trash_file`/
// `redirects_tombstone`/`webhooks_delete_subscription`): it needs each domain's real
// `build<Domain>Registrations` wired for real to prove the allowlist entry actually works through
// this route, not just that the tool is declared somewhere in source — the same class of gap
// `media_trash_asset` shipped with for one commit, just not yet exploited for these five.
const TOOL_REGISTRATION_TEST_FROM_EXTRA = [
  "^apps/website/src/assistant/__tests__/byok-provider-turn\\.test\\.ts$",
  "^apps/website/src/assistant/__tests__/mcp-ui-tool-calls-route\\.integration\\.test\\.ts$",
  "^apps/website/src/assistant/__tests__/mcp-ui-tool-calls-route\\.content-search\\.integration\\.test\\.ts$",
  "^apps/website/src/assistant/__tests__/mcp-ui-tool-calls-route\\.media-trash-asset\\.integration\\.test\\.ts$",
  "^apps/website/src/assistant/__tests__/mcp-ui-tool-calls-route\\.delete-confirmation-family\\.integration\\.test\\.ts$",
  "^apps/website/src/assistant/__tests__/tool-contribution-registry\\.test\\.ts$",
];

// Per-module extra exceptions beyond the generic carve-outs above, each sourced directly from the
// already-reviewed 2026-08-13 API-surface trace reports rather than re-derived. Modules not in
// this map either have no exceptions beyond the generic ones (comments, entries — their trace
// found nothing else needed) or haven't been traced yet (everything outside the 9 modules the
// three trace reports cover — see plan doc §3.8/§5 for the list and next steps).
const EXTRA_TO_EXEMPT = {
  // trace-assistant §3.2 confirms mcp-federation/{config,presets}.ts by name as a deliberate
  // plugin-registration seam ("a first-party plugin module registering itself against a public
  // registry ... correct today and needs no fix"). ports.ts/trust.ts are reached the same way by
  // the plugin's own test (not counted in the trace's edge metric, which excludes test files).
  // adapter.stdio.ts, adapter.memory.ts, registrations.ts, bootstrap.ts stay guarded — nothing
  // outside assistant reaches them today.
  assistant: ["^apps/website/src/assistant/mcp-federation/(config|presets|ports|trust)\\.ts$"],
  // trace-B §2: features/taxonomy/index.ts's own header names gated-hooks.ts as deliberately
  // excluded ("composes core/gated-mutations, a kernel that has not been extracted, so it is
  // composition over a host-owned module") — reached by a non-composition-root route handler.
  "features/taxonomy": ["^apps/website/src/features/taxonomy/gated-hooks\\.ts$"],
  // trace-A's forms section (F-1): exposes only ports.ts/errors.ts/types.ts through the new
  // index.ts, deliberately leaving these Category-3 single-purpose files reached directly by
  // their one dedicated caller — barreling them would be "inventing a dispatcher nobody asked
  // for" (the trace's own words).
  "features/forms": [
    "^apps/website/src/features/forms/forms\\.ts$",
    "^apps/website/src/features/forms/notify-subscriber\\.ts$",
    "^apps/website/src/features/forms/submit-service\\.ts$",
    "^apps/website/src/features/forms/write-service\\.ts$",
  ],
  // trace-A's newsletter section (N-1): exposes only errors.ts/ports.ts through the new index.ts,
  // deliberately leaving these 7 Category-3 files — each already funneled through a scoped local
  // composition file (server/inbound/admin-http/routes/newsletter/deps.ts, type-only) or reached by one
  // dedicated route handler per function, the same "fragmented HTTP route handler" shape as
  // forms' write-service.ts above.
  "features/newsletter": [
    "^apps/website/src/features/newsletter/campaign-write-service\\.ts$",
    "^apps/website/src/features/newsletter/confirmation\\.ts$",
    "^apps/website/src/features/newsletter/hooks\\.ts$",
    "^apps/website/src/features/newsletter/lists\\.ts$",
    "^apps/website/src/features/newsletter/send-pipeline\\.ts$",
    "^apps/website/src/features/newsletter/subscriptions\\.ts$",
    "^apps/website/src/features/newsletter/unsubscribe\\.ts$",
  ],
  // 2026-08-17 no-deep-imports:features/deployments triage: `static-publish/` and
  // `publish-credentials/` are genuine nested modules — each has its own directory, its own
  // `index.ts`, and its own ADR-009 §1 "Public surface for the X sub-feature" header, one level
  // below `features/deployments/index.ts`. The `noDeepImportRules` generator only special-cases
  // the TOP-level `apps/website/src/${mod}/index.ts` (no first-class concept of a nested guarded sub-module),
  // so every external reach into either sub-barrel's `index.ts` was flagged as a deep import even
  // though it is already going through that sub-feature's own curated door. Re-exporting both
  // sub-barrels' content through the parent `index.ts` instead was tried and reverted — it moved
  // propagation cost (all-import) 11.56% -> 15.36%, because every OTHER consumer of the parent
  // barrel (e.g. anyone reaching only `DeploymentsReadRepoPort`) would have inherited both
  // sub-features' entire transitive graph too. Only each sub-barrel's own `index.ts` is exempted —
  // every other file inside `static-publish/`/`publish-credentials/` (types.ts, adapter.ts,
  // store.ts, verify.ts, etc.) stays guarded; this does not loosen access to those.
  //
  // `publish-agent-tools.ts` is exempted too, for a related but distinct reason: it is this
  // module's own tool-registration seam file (`TOOL_REGISTRATION_SEAM_TO` below already names it
  // by pattern), and it imports `RouteDeps` from `server/routes/types.ts` — routing it through the
  // top `index.ts` barrel measured propagation cost (all-import) at 15%+ (vs. an 11.56% baseline)
  // because every barrel consumer would inherit that god-type's entire reachable set. Its two real
  // external consumers today (`server/__tests__/routes/publish-site-route.test.ts`, `assistant/
  // __tests__/mcp-ui-tool-calls-route.static-publish.integration.test.ts`) build the real
  // registrations directly to verify route wiring end-to-end, the same shape every other domain's
  // tool-registrations/agent-tools seam already gets reached by its own contract tests.
  "features/deployments": [
    "^apps/website/src/features/deployments/(static-publish|publish-credentials)/index\\.ts$",
    "^apps/website/src/features/deployments/publish-agent-tools\\.ts$",
  ],
  // 2026-10-12: `product-root.ts` is a node:fs/node:path leaf, reached directly by the public
  // `render.ts`, which also runs inside the 64 MB theme render workers. Through `index.ts` that one
  // `resolveAppDistDir` import loaded site-registry/repair-site/new-site-owner and with them the
  // whole database stack (worker OOM in prod; `worker-import-graph.test.ts`). Every other site-dir
  // file stays guarded.
  "platform/site-dir": ["^apps/website/src/platform/site-dir/product-root\\.ts$"],
};

// Curated entries from r26's multi-entry plan; implementations and registration wiring stay private.
const PUBLIC_ENTRIES = {
  assistant: [
    "mcp-services", "host-ports",
    "public-assistant-settings", "public-assistant-availability",
    // Narrow host contracts for agent inventory, run context and preferences. The aggregate
    // entry would load the visitor runtime and credential services for these callers.
    "agents", "daemon-core-protocol", "agent-session-preset",
    "run-active-context", "run-page-context", "run-start-context", "runtime-preferences",
    "tool-catalog-query", "component-catalog-query", "playbook", "subagent-settings",
  ],
  // Inline and background drains share the host's retry policy.
  "contracts/core/events": ["outbox-worker"],
  // Public page reads and render workers use these existing owners without loading feature-wide
  // barrels. worker-import-graph.test.ts guards the runtime graph behind these narrow entries.
  "features/analytics": ["pageview-client"],
  "features/comments": ["public-markers"],
  "features/content-types": ["write-service"],
  "features/deployments": ["contracts"],
  "features/entries": ["contracts", "render-entry", "public-read", "public-pages"],
  "features/forms": ["render-entry"],
  "features/media": ["contracts", "public-urls", "attachment-tools", "bootstrap", "guard-rendition-repo", "access-evidence"],
  "features/members": ["access-resolver"],
  "features/navigation": ["render-entry"],
  // Inbound route adapters share newsletter port builders with the tools. The page permission
  // seam lets other authoring tools use the same grant without reaching the editor internals.
  "features/newsletter": ["deps-builders"],
  "features/pages": ["permissions"],
  "features/post": ["contracts", "rendering", "read-model", "post", "post-read", "public-reads", "post-update", "post-trash", "search-host-config"],
  "features/presentation": ["active-theme-id"],
  "features/seo": ["page-head-contributor"],
  "features/settings": ["site-title"],
  "features/taxonomy": ["contracts", "render-entry", "content-targets", "term-sync"],
  "features/theme": [
    "catalog", "asset-operations", "static-render", "render-contract", "font-links",
    "token-aliases", "entry-list-markup", "active-theme", "static-asset-contract", "theme", "theme-id-aliases",
    "preview-policy", "theme-roster-ports", "held-back-themes", "held-back-gated-hooks", "held-back-choice",
    "theme-page-eligibility", "visitor-publication",
    "static-render-content", "static-render-menus", "static-render-previews",
    "static-template-choice", "static-template-resolution",
  ],
  "platform/site-dir": ["moves", "errors"],
};

// r26 Part A c-dispositions, IDs 15,16,18,30,32,37,81,87,88,89,91,92,94,95,
// 101,102,103,104,105,126,130,158,159,162. These are edges, never blanket caller exemptions.
const REVIEWED_IMPORT_PAIRS = [
  ["features/asset-transfer/copy-tool.ts", "features/media/document-archive.ts"],
  ["features/site-backup/import-verifier-projection.ts", "features/media/document-archive.ts"],
  ["server/inbound/admin-http/routes/media/upload.ts", "features/media/document-archive.ts"],
  ["server/inbound/assistant/agent-daemon-server.ts", "features/media/document-archive.ts"],
  ["server/inbound/public-http/http/site/render/template-render-data.ts", "features/media/public-path.ts"],
  ["features/deployments/static-publish/adapter.ts", "features/theme/public-page-security-headers.ts"],
  ["features/site-export/site-exporter.ts", "features/theme/public-page-security-headers.ts"],
  ["features/site-export/theme-preview-manifest.ts", "features/theme/preview-switcher-html.ts"],
  ["features/site-export/theme-preview-manifest.ts", "features/theme/preview-switcher.ts"],
  ["server/inbound/admin-http/routes/presentation/get.ts", "features/theme/theme-preview-image.ts"],
  ["server/inbound/admin-http/routes/themes/preview.ts", "features/theme/theme-preview-image.ts"],
  ["server/inbound/public-http/http/site/handlebars-render.ts", "features/theme/handlebars-allowlist.ts"],
  ["server/inbound/public-http/http/site/liquid-render.ts", "features/theme/liquid-allowlist.ts"],
  ["server/inbound/public-http/middleware/public-page-security-headers.ts", "features/theme/public-page-security-headers.ts"],
  ["server/inbound/public-http/middleware/theme-asset-dirs.ts", "features/theme/theme-id-aliases.ts"],
  ["server/inbound/public-http/middleware/theme-preview-switcher.ts", "features/theme/active-theme.ts"],
  ["server/inbound/public-http/middleware/theme-preview-switcher.ts", "features/theme/preview-switcher-html.ts"],
  ["server/inbound/public-http/middleware/theme-preview-switcher.ts", "features/theme/preview-switcher.ts"],
  ["cli/commands/plugin/install.ts", "platform/site-dir/boot-site-dir.ts"],
  ["server/runtime/boot/content-db-schema-guard.ts", "platform/site-dir/read-applied-schema-identity.ts"],
  ["server/runtime/boot/content-db-schema-guard.ts", "platform/site-dir/schema-guard.ts"],
  ["server/runtime/lifecycle/local-site-process.ts", "platform/site-dir/read-site-dir.ts"],
  // Credentials composition and the call route each need the narrow settings tool binding they use.
  ["server/routes/route-deps/credentials-deps.ts", "features/settings/tool-registrations.ts"],
  ["server/inbound/admin-http/routes/tools/call.ts", "features/settings/local-access-tools.ts"],
  // Settings HTTP writes apply the domain's write policy at the route boundary.
  ["server/inbound/admin-http/routes/settings/shared.ts", "features/settings/settings-write-policies.ts"],
  // Renderers read narrow settings projections without loading the settings write service.
  ["server/inbound/public-http/routes/site/pages/render-context/widgets.ts", "features/settings/public-assistant-settings.ts"],
  ["server/inbound/public-http/routes/site/pages/render-context/site-title.ts", "features/settings/site-title-legacy.ts"],
  ["assistant/index.ts", "features/settings/public-assistant-settings.ts"],
  // The CLI command provisions token sign-in through the same guarded client as the server.
  ["cli/commands/agent-plugin-tokens.ts", "platform/http/client.ts"],
  ["cli/commands/agent-plugin-tokens.ts", "platform/http/egress-policies.ts"],
  // Site-key consumers bind source resolution at boot, credential recovery, backup and deployment.
  ["cli/commands/deploy-config.ts", "features/webhooks/site-key-read-bindings.ts"],
  ["features/deployments/deploy-ops/run-ops.ts", "features/webhooks/keyring.env.ts"],
  ["features/deployments/deploy-ops/run-ops.ts", "features/webhooks/site-key-read-bindings.ts"],
  ["features/site-backup/backup-service.ts", "features/webhooks/keyring.env.ts"],
  ["features/site-backup/backup-service.ts", "features/webhooks/site-key-read-bindings.ts"],
  ["server/inbound/admin-http/routes/system/site-key.ts", "features/webhooks/keyring.env.ts"],
  ["server/inbound/admin-http/routes/system/site-key.ts", "features/webhooks/site-key-read-bindings.ts"],
  ["server/runtime/boot/boot-readiness-gate.ts", "features/webhooks/keyring.env.ts"],
  ["server/runtime/boot/boot-readiness-gate.ts", "features/webhooks/site-key-read-bindings.ts"],
  ["server/runtime/boot/site-key-boot-notice.ts", "features/webhooks/keyring.env.ts"],
  ["server/runtime/boot/site-key-boot-notice.ts", "features/webhooks/site-key-read-bindings.ts"],
  // Daemon adapters bind the assistant-owned transport, run permissions and UI callbacks.
  ["server/inbound/assistant/agent-daemon-run-launch.ts", "assistant/mcp-injection.ts"],
  ["server/inbound/assistant/agent-daemon-run-start.ts", "assistant/daemon-access.ts"],
  ["server/inbound/assistant/agent-daemon-run-start.ts", "assistant/mcp-injection.ts"],
  ["server/inbound/assistant/agent-daemon-scope-attachments.ts", "assistant/daemon-access.ts"],
  ["server/inbound/assistant/agent-daemon-scope-http.ts", "assistant/a2ui-actions-route.ts"],
  ["server/inbound/assistant/agent-daemon-scope-http.ts", "assistant/admin-frontend-owner.ts"],
  ["server/inbound/assistant/agent-daemon-scope-http.ts", "assistant/daemon-access.ts"],
  ["server/inbound/assistant/agent-daemon-scope-http.ts", "assistant/frontend-control-capabilities.ts"],
  ["server/inbound/assistant/agent-daemon-scope-http.ts", "assistant/mcp-ui-tool-calls-route.ts"],
  ["server/inbound/assistant/agent-daemon-scope-http.ts", "assistant/read-only-tool-constraint.ts"],
  ["server/inbound/assistant/agent-daemon-scope-http.ts", "assistant/tool-catalog-principal-scope.ts"],
  ["server/inbound/assistant/agent-daemon-scope-http.ts", "assistant/tool-recovery-preset.ts"],
  ["server/inbound/assistant/agent-daemon-scope-lifetime.ts", "assistant/daemon-access.ts"],
  ["server/inbound/assistant/agent-daemon-scope-runtime.ts", "assistant/daemon-access.ts"],
  ["server/inbound/assistant/agent-daemon-scope-runtime.ts", "assistant/mcp-injection.ts"],
  ["server/inbound/assistant/agent-daemon-scope-tools.ts", "assistant/admin-frontend-owner.ts"],
  ["server/inbound/assistant/agent-daemon-scope-tools.ts", "assistant/assistant-tool-approval-policy.ts"],
  ["server/inbound/assistant/agent-daemon-scope-tools.ts", "assistant/frontend-control-capabilities.ts"],
  ["server/inbound/assistant/agent-daemon-scope-tools.ts", "assistant/lost-frontend-binding.ts"],
  ["server/inbound/assistant/agent-daemon-scope-tools.ts", "assistant/read-only-tool-constraint.ts"],
  ["server/inbound/assistant/agent-daemon-scope-tools.ts", "assistant/rewrap-page-navigate-error.ts"],
  ["server/inbound/assistant/agent-daemon-scope-tools.ts", "assistant/tool-approval-policy.ts"],
  ["server/inbound/assistant/agent-daemon-scope-tools.ts", "assistant/tool-recovery-preset.ts"],
  ["server/inbound/assistant/agent-daemon-scope.ts", "assistant/daemon-access.ts"],
  ["server/inbound/assistant/agent-daemon-server.ts", "assistant/daemon-access.ts"],
  ["server/inbound/assistant/agent-daemon-site-tools.ts", "assistant/tool-audit-preset.ts"],
  ["server/inbound/assistant/agent-plugin-preflight-events.ts", "assistant/daemon-access.ts"],
  ["server/inbound/assistant/assistant-system-overlay.ts", "assistant/credential-guidance.ts"],
  ["server/inbound/assistant/assistant-tool-access.ts", "assistant/cli-permission-layer.ts"],
  ["server/inbound/assistant/durable-run-routes.ts", "assistant/credential-chat-intake.ts"],
  ["server/inbound/assistant/durable-run-routes.ts", "assistant/daemon-access.ts"],
  ["server/runtime/lifecycle/assistant-daemon-connection.ts", "assistant/daemon-access.ts"],
  ["server/runtime/lifecycle/daemon-supervisor.ts", "assistant/daemon-access.ts"],
  // The public confirmation adapter delegates the visitor approval and origin checks to their owner.
  ["server/inbound/public-http/routes/site-assistant-confirm.ts", "assistant/site/visitor-confirmation-gate.ts"],
  ["server/inbound/public-http/routes/site-assistant-confirm.ts", "assistant/site/visitor-confirmations.ts"],
  ["server/inbound/public-http/routes/site-assistant-confirm.ts", "assistant/site/visitor-request-origin.ts"],
].map((pair) => pair.map((file) => `^apps/website/src/${file.replaceAll(".", "\\.")}$`));

// These leaves form the existing host bindings for catalog registration and dispatch. Keep each
// exception on its actual caller so an additional private import still fails the boundary check.
const REVIEWED_TOOL_REGISTRATION_IMPORTS = {
  "server/runtime/composition/tool-catalog-manifest.ts": [
    // The host constructs guarded transports and binds its approval and discovery policies.
    "platform/http/client.ts",
    "platform/http/egress-policies.ts",
    "assistant/tool-approval-policy.ts",
    "assistant/tool-search-keywords.ts",
    // These feature-owned bindings supply the catalog's concrete handlers and collaborator ports.
    "features/theme/trash-theme-tool.ts",
    "features/theme/set-active-theme-tool.ts",
    "features/theme/preview-switcher-tools.ts",
    "features/theme/import-theme-file-tool.ts",
    "features/theme/duplicate-theme-tool.ts",
    "features/settings/visitor-tools-agent-tools.ts",
    "features/settings/local-access-tools.ts",
    "features/post/preview-tool.ts",
    "features/post/post-tool-policy.ts",
    "features/pages/tool-host.ts",
    "features/members/mail-transport.ts",
    "features/media-import/import-video-conversion.ts",
  ],
  "assistant/tool-registrations.ts": [
    // Dispatch assembles these handler ports, including the host-side deployment operation.
    "features/theme/trash-theme-tool.ts",
    "features/theme/set-active-theme-tool.ts",
    "features/theme/preview-switcher-tools.ts",
    "features/pages/tool-host.ts",
    "features/deployments/publish-tool-deps.ts",
    "features/deployments/deploy-ops/run-ops.ts",
  ],
};

function sourceFilePattern(file) {
  return `^apps/website/src/${file.replaceAll(".", "\\.")}$`;
}

function toolRegistrationRules({ mod, modPath, internals, extraToExempt }) {
  // The tool-registration-seam caller is excluded from the main rule above (so it isn't
  // double-flagged), but that exclusion must not become a blanket pass into the rest of the
  // module — this rule re-polices it, allowing ONLY tool-registrations.ts/agent-tools.ts.
  //
  // `from.pathNot: modPath` (2026-08-18, never-investigated-rule triage): when mod is
  // "assistant" itself, `TOOL_REGISTRATION_SEAM_FROM` matches `assistant/tool-registrations.ts`
  // — a file that LIVES INSIDE the module this instantiation is policing. Without the
  // exclusion, the rule flagged that file's own ordinary intra-module imports (its sibling
  // `tool-contribution-registry.ts`'s `listToolContributors`, and the two env-gated
  // `demo-{a2ui,choices}-tool.ts` stubs) as if they were an external seam-caller reaching in —
  // there is no such caller/callee boundary when both files are the same module's own
  // internals; every other generated rule already exempts a module's own path from checks
  // against itself (see `noDeepImportRules`'s primary rule's `pathNot: [modPath, ...]` above),
  // this one just missed it because its `from` is a fixed pattern instead of derived from
  // `mod`. Verified: `assistant`'s `EXTRA_TO_EXEMPT` entry (mcp-federation) and every other
  // guarded module are unaffected — `modPath` for any mod other than "assistant" cannot match
  // `apps/website/src/assistant/tool-registrations.ts` or `apps/website/src/server/runtime/composition/tool-catalog-manifest.ts`.
  const rule = {
    name: `no-non-seam-deep-imports-from-tool-registration-caller:${mod}`,
    severity: "error",
    comment: `Tool registration callers may import ${mod}'s registration seams and reviewed bindings.`,
    from: { path: TOOL_REGISTRATION_SEAM_FROM, pathNot: [modPath] },
    to: { path: internals, pathNot: [TOOL_REGISTRATION_SEAM_TO, ...extraToExempt] },
  };
  const reviewed = Object.entries(REVIEWED_TOOL_REGISTRATION_IMPORTS).map(([caller, targets]) => ({
    caller: sourceFilePattern(caller),
    targets: targets.filter(target => target.startsWith(`${mod}/`)).map(sourceFilePattern),
  })).filter(({ targets }) => targets.length > 0);
  return [
    { ...rule, from: { ...rule.from, pathNot: [modPath, ...reviewed.map(({ caller }) => caller)] } },
    ...reviewed.map(({ caller, targets }) => ({
      ...rule,
      name: `${rule.name}:${caller}`,
      from: { ...rule.from, path: caller },
      to: { ...rule.to, pathNot: [...rule.to.pathNot, ...targets] },
    })),
  ];
}

function noDeepImportRules(mod) {
  const modPath = `^apps/website/src/${mod}`;
  const internals = `^apps/website/src/${mod}/(?!index\\.ts$).+`;
  const extraToExempt = [
    ...(EXTRA_TO_EXEMPT[mod] ?? []),
    ...(PUBLIC_ENTRIES[mod] ?? []).map((entry) => `^apps/website/src/${mod}/${entry}\\.ts$`),
  ];
  const reviewedPairs = REVIEWED_IMPORT_PAIRS.filter(([, to]) => to.startsWith(`^apps/website/src/${mod}/`));
  const reviewedCallers = [...new Set(reviewedPairs.map(([from]) => from))];

  // The primary deep-import checks were promoted after each violation was resolved through a
  // public entry or a reviewed exception. Companion rules use separate enforcement because their
  // callers have different boundary requirements.
  //
  // How the per-module promotion earned `error` (the former PROMOTED_NO_DEEP_IMPORTS set, now every
  // module): modules whose `no-deep-imports:<mod>` rule has had its full per-file Category 1/2/3 triage done
  // (every violation resolved to a mechanical redirect, a barrel export, or a named config exemption —
  // no open design question) and re-verified at 0 violations were promoted from `warn` to `error`.
  // Promotion was per-module and applies only to the primary `no-deep-imports` rule. Companion
  // rules use separate enforcement because their callers have different boundary requirements.
  // The triage records behind the first promotions:
  //  - features/post: 2026-08-13-features-post-deep-import-trace.md — 25 violations (20 wrong-door redirects, 2
  //    barrel additions, 3 tool-registration-seam exemptions), re-verified at 0 after the fix.
  //  - features/deployments: 2026-08-17 no-deep-imports:features/deployments triage — 19 violations (2 EXTRA_TO_EXEMPT
  //    registrations covering 3 files — static-publish/index.ts, publish-credentials/index.ts,
  //    publish-agent-tools.ts, all pre-existing legitimate doors the rule generator had no way to
  //    recognize — plus 2 barrel additions to index.ts and 2 redirects up to the publish-credentials
  //    sub-barrel), re-verified at 0 after the fix.
  //  - 2026-08-17 long-tail sweep (12-module dispatch) — each driven to 0 and re-verified:
  //     - origin: 5 wrong-door redirects (newsletter/{unsubscribe,launch-gate,confirmation}.ts).
  //     - features/theme: 1 wrong-door redirect + 1 barrel addition (theme-files.ts's Explore-screen
  //       file read/write surface, no self-cycle risk, no exclusion note).
  //     - features/commerce: 1 wrong-door redirect + 1 barrel addition (storefront.ts's read-model
  //       mapper, matching the barrel's own `export *` pattern).
  //     - seo: 1 wrong-door redirect (put-entry.ts's invalidateSitemapCache).
  //     - routing: 1 wrong-door redirect (seo.ts's RouteResolverDeps type).
  //     - members: 1 wrong-door redirect (server-modules.unit.test.ts's ConsoleMailerAdapter).
  //  - 2026-08-18 cheap-tail sweep (session 16 handoff's "Next Steps" item 1) — each driven to 0 and
  //    re-verified:
  //     - widgets/resolvers: 3 wrong-door redirects, all onto a new barrel addition (the three real
  //       v1 resolver factories — createRecentEntriesResolver/createMenuResolver/
  //       createContactFormResolver — each reached only by its own dedicated unit/integration test).
  //     - media: 2 wrong-door redirects (CORE_PUBLIC_TRANSFORM_NAME, already re-exported from
  //       index.ts via bootstrap.ts).
  //     - comments: 2 warnings resolved by adding tool-contribution-registry.test.ts to
  //       TOOL_REGISTRATION_TEST_FROM_EXTRA (same shape as the three test files already there — a
  //       contract test building fixtures against a domain's real tool-registrations.ts/agent-tools.ts
  //       seam), not a barrel change.
  //     - site-dir: 2 warnings resolved by adding cli/commands/export.ts to COMPOSITION_ROOTS — it is
  //       architecturally identical to serve.ts (same bootSiteDir/resolveDirectoryTarget reach). Its
  //       SQLite adapter companion is governed by the separate production-value rule.
  const moduleRule = {
    name: `no-deep-imports:${mod}`,
    // See plan doc §5 for the promotion criteria.
    severity: "error",
    comment: `ADR-009 Decision §1 — ${mod}'s public surface is its index.ts and named public entries; nothing outside the module (or db/sqlite reaching for a value rather than a type, or the tool-registration seam reaching anything other than tool-registrations.ts/agent-tools.ts) may import its internals directly.`,
    from: {
      path: "^apps/website/src",
      pathNot: [
        modPath,
        TEST_FILES,
        DB_SQLITE,
        ...COMPOSITION_ROOTS,
        TOOL_REGISTRATION_SEAM_FROM,
        TOOL_REGISTRATION_TEST_FROM,
        ...TOOL_REGISTRATION_TEST_FROM_EXTRA,
      ],
    },
    to: { path: internals, pathNot: extraToExempt },
  };
  return [
    {
      ...moduleRule,
      from: { ...moduleRule.from, pathNot: [...moduleRule.from.pathNot, ...reviewedCallers] },
    },
    // Re-police each reviewed caller against every other private target, at the same severity.
    ...reviewedCallers.map((caller) => ({
      ...moduleRule,
      name: `${moduleRule.name}:${caller}`,
      from: { ...moduleRule.from, path: caller },
      to: { path: internals, pathNot: [
        ...extraToExempt,
        ...reviewedPairs.filter(([from]) => from === caller).map(([, to]) => to),
      ] },
    })),
    {
      // `from.pathNot: ".*/__tests__/.*"` (2026-08-18, never-investigated-rule triage): the
      // remaining 3 violations across all 30 modules were all `db/sqlite/__tests__/*.sqlite.
      // {test,integration.test}.ts` files, not production adapters — `webhook-{subscription,
      // delivery}-repo.sqlite.test.ts` each run one shared `runContractSuite` against BOTH the
      // real `Sqlite*Repo` adapter under test AND `webhooks/repo.memory.ts`'s in-memory reference
      // implementation, to prove both satisfy the same port contract identically (the value import
      // is the reference fake, needed to construct it — not a port type);
      // `database-introspection-adapter.sqlite.integration.test.ts` calls `site-dir/schema-guard.
      // ts`'s real `runtimeSchemaVersion()` to cross-check the adapter's own introspection against
      // an independently-computed runtime schema identity. Same "contract/integration test needs
      // the real concrete internals" reasoning `core-no-server-or-app-imports` and
      // `only-composition-constructs-concrete-adapters` (both above) already accept via the
      // identical `.*/__tests__/.*` pattern — reused verbatim, not a new exemption shape. This
      // rule's own comment ("db/sqlite ADAPTERS ... never a runtime value") was always about
      // production adapter code; a test exercising two implementations against one contract suite
      // was never the concern it was written to police.
      name: `no-deep-value-imports-from-db-sqlite:${mod}`,
      severity: "error",
      comment: `db/sqlite adapters may deep-import ${mod}'s port TYPES (the contract they implement) but never a runtime value.`,
      from: { path: DB_SQLITE, pathNot: TEST_FILES },
      to: { path: internals, pathNot: extraToExempt, dependencyTypesNot: ["type-only"] },
    },
    ...toolRegistrationRules({ mod, modPath, internals, extraToExempt }),
  ];
}

// ---------------------------------------------------------------------------------------------
// feature-rank:<n> — no runtime import cycle between feature folders. Generated from one table,
// `development/boundaries/feature-ranks.json` (one row per feature folder; the same file
// `development/scripts/check-feature-ranks.mjs` checks against the folder list, because an edge
// rule cannot see a folder that has no edges).
//
// Rank = the longest runtime import chain below the feature. The rule: a feature may value-import
// only features of a STRICTLY lower rank. Same rank is not allowed, so no pair can ever be mutual,
// and any graph that obeys a strict rank is acyclic. The table is a ratchet of today's legitimate
// edges, not an ideal architecture: lowering a rank is a one-line change this rule itself
// verifies; a new upward need is solved with a port the composition root binds, not by re-ranking
// around it.
//
// `severity: "error"` since the five edges that closed the cycle were cut (S6): the count is 0, so a
// new upward feature import fails `check:boundaries` at once.
//
// `dependencyTypesNot` needs BOTH values: "type-only" covers `import type`, and dependency-cruiser
// tags an `import("x").T` type node as "type-import" (without it such a node is reported as a
// value import). The filter is safe here although `no-circular` above explains why it cannot be
// used on a reachability rule: this rule judges one edge at a time, the same use
// `only-composition-constructs-concrete-adapters` makes of it.
//
// The filter is right ONLY while Tovu's compiler drops `import { type A } from "x"` (no
// `verbatimModuleSyntax` in tsconfig.json), so "type-only before compilation" equals "not in the
// emitted JavaScript". If `verbatimModuleSyntax` is ever turned on, such an import is emitted as
// `import {} from "x"` and still loads the module: this rule must then read imports after
// compilation (`tsPreCompilationDeps: false`) and drop the type filter.
//
// Tests are out of scope (they may import any feature), matching the rules above.
const FEATURE_RANK = JSON.parse(readFileSync(new URL("./development/boundaries/feature-ranks.json", import.meta.url), "utf8"));
const FEATURES = "apps/website/src/features";
const FEATURE_RANK_TESTS = ".*/__tests__/.*|\\.test\\.ts$";
const featureAlternatives = (names) => names.map((name) => name.replace(/-/g, "\\-")).join("|");
const FEATURE_RANK_RULES = [...new Set(Object.values(FEATURE_RANK))].sort((a, b) => a - b).map((rank) => {
  const here = Object.keys(FEATURE_RANK).filter((name) => FEATURE_RANK[name] === rank);
  const sameOrHigher = Object.keys(FEATURE_RANK).filter((name) => FEATURE_RANK[name] >= rank);
  return {
    name: `feature-rank:${rank}`,
    severity: "error",
    comment: "A feature may value-import only features of a strictly lower rank (development/boundaries/feature-ranks.json). Need something from above? Declare a port and let the composition root bind it.",
    // The group in `from.path` is the importing feature; `$1` in `to.pathNot` then skips imports inside that feature.
    from: { path: `^${FEATURES}/(${featureAlternatives(here)})/`, pathNot: FEATURE_RANK_TESTS },
    to: { path: `^${FEATURES}/(${featureAlternatives(sameOrHigher)})/`, pathNot: `^${FEATURES}/$1/`, dependencyTypesNot: ["type-only", "type-import"] },
  };
});

export default {
  forbidden: [...HAND_WRITTEN_RULES, ...FEATURE_RANK_RULES, ...GUARDED_MODULES.flatMap(noDeepImportRules)],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
  },
};
