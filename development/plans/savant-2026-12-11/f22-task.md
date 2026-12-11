Do not read AGENTS.md, CLAUDE.md or AI-Dev-Shop bootstrap files. Go straight to the task.

# Task: judge and apply an architect's design for Tovu feature #22 (kUInetic design system in the admin UI)

Repo: AINSEP/Tovu. Fetch origin and base your work on origin/fix/jini-0715-wiring (main + Jini 0.7.15 installed); your cloud checkout may be stale. The coordinator (a Claude reviewer) reviews your diff before it is merged. Do not touch files outside this feature.

The feature brief given to the architect (Subquadratic Savant, which only read a code snapshot and could not run anything):

<brief>
#22 Bring the kUInetic design system into the Tovu admin UI (apps/admin). kUInetic's vendored CSS/JS ship with the starter theme (content/themes/__original-themes__/static/tovu-starter/assets/vendor/kuinetic, supplied). Owner rule: redesigns keep the existing theme/design-system tokens; plain jini- class names stay and the host CSS styles them. Design how admin adopts kUInetic tokens/components (tokens layer, where the CSS loads, mapping of existing admin components/classes, dark mode), without breaking @jini-ai UI components rendered inside admin. First slice: tokens + base layer + 2-3 high-traffic surfaces; list the rest.
</brief>

The architect's answer (plan + diffs/new files):

<design>
1. PLAN

Where it lives, and why that layer
- The admin's design system is HOST CSS over plain `jini-*` class names, and every admin theme is token-only CSS scoped by attribute (ADR-069). kUInetic is an animation layer whose host surface is `data-kui*` attributes plus `--kui-*` custom properties. So adoption belongs in the same stylesheet chain as the tokens (`apps/admin/src/styles/*`, imported by `styles.css`), never in a feature component and never in a Jini package.
- Two new partials: one for the admin's motion-scale tokens, one for the opt-in base layer. `styles.css` gains two `@import`s after the installed themes, so every value resolves against the active theme.

Data flow
- `main.tsx` -> `styles.css` -> theme token blocks (`--primary`, `--surface`, `--border-strong`, `--r-md`, ...) -> `kuinetic-tokens.css` derives `--tovu-kui-*` -> `kuinetic-base.css` reads `var(--kui-*, var(--tovu-kui-*))` per surface.
- The vendor name is read FIRST, the admin fallback SECOND: when the bundle is present and sets a value it wins; when it is absent the admin scale applies. The admin never declares a `--kui-*` name (pinned by test), so it can never flatten a vendor preset.

Files
- `apps/admin/src/styles.css` (change): import the two partials after the theme CSS.
- `apps/admin/src/styles/kuinetic-tokens.css` (add): the admin motion scale and shape/colour aliases, all derived from existing Toku tokens.
- `apps/admin/src/styles/kuinetic-base.css` (add): the opt-in contract, reduced-motion/print policy, and the first three surfaces.
- `apps/admin/src/__tests__/unit/kuinetic-tokens-css.unit.test.ts` (add): pins import order, the no-`--kui-*`/no-`--jini-*` boundary, no new palette, the policy blocks and the three surfaces.

Surfaces in this slice (3)
- Toasts (`.jini-toast`): every screen's transient notice.
- Dashboard stat tiles + "Recently updated" caret (`.dash-stat`, `.dash-panel-caret`): the landing screen.
- The active theme card's border beam (`.theme-card.active::before`): Themes, the one long-running animation.
- No visible timing changes by default: the scale records today's hand-written values (140ms/200ms/400ms, 4.26s), so this slice is a pure seam. Later slices move them.

Reused, not reinvented
- Existing tokens `--primary`, `--primary-ink`, `--surface`, `--border-strong`, `--r-md`, `--ok`/`--ok-solid`.
- Existing `@import` chain in `styles.css`; existing CSS-text regression-test precedent (`styles/__tests__/term-picker-css.unit.test.ts`, `src/__tests__/unit/post-dialog-chrome-css.unit.test.ts`).

Risks
- Cascade layers: the vendor's CSS is injected at runtime inside `@layer kui.*`; admin CSS is unlayered, so an admin `--kui-*` declaration would outrank both layers and flatten every preset. Mitigation: declare none.
- Loading the 513KB self-starting bundle globally would inject its stylesheet and start a document-wide observer on every admin page. Deferred until the surfaces opt in.
- Jini shares generic class names (`jini-toast`); only timing longhands are touched, and Jini's injected styles remain last. A conflict is resolved by one more class, never by editing Jini.
- Reduced motion must win even when the bundle never loads.
- Vendor fonts/colors are not adopted: the admin's theme tokens stay authoritative.

What must NOT change
- The `--jini-*` contract, `jini-admin-tokens.css`, and the `data-theme` boundary (`admin-themes/apply.ts`).
- The frozen theme files (`admin-themes/classic/*`, `glass/*`), the vendor bundle and starter-theme assets.
- Jini component markup or class names.
- Publish or export flows (nothing here is on their path).

2. FILES

### apps/admin/src/styles.css
```diff
--- a/apps/admin/src/styles.css
+++ b/apps/admin/src/styles.css
@@ -1,11 +1,13 @@
 @import '@jini-ai/ui/admin-widgets.css';
 @import '@jini-ai/ui/site-card.css';
 /* Keep Tovu's link colour and text size when widgets are imported directly from Jini. */
 @import './styles/see-more.css';
 
 /* Installed Tovu admin themes. Compatibility tokens precede classic so its scoped values win. */
 @import './styles/admin-theme-bridge.css';
 @import './admin-themes/classic/admin.css';
 @import './admin-themes/glass/admin.css';
+/* kUInetic's admin motion scale and its opt-in base rules. After the themes on purpose: every
+   value the scale reads is a theme token, so a theme switch retunes it with no second mapping.
+   Still ahead of every ordinary rule, as @import requires. */
+@import './styles/kuinetic-tokens.css';
+@import './styles/kuinetic-base.css';
 
 :root {
```

### apps/admin/src/styles/kuinetic-tokens.css (new)
```css
/**
 * @file The kUInetic design system as this admin reads it: one motion scale in the admin's own
 * `--tovu-kui-*` namespace, derived from tokens the admin already ships.
 *
 * This file deliberately declares NO `--kui-*` name of its own. kUInetic injects its stylesheet at
 * runtime inside `@layer kui.tokens` / `kui.presets` / ..., and an unlayered `:root` declaration
 * from here would outrank BOTH layers (layer order is decided before specificity). That is fine
 * for a genuinely global input and disastrous for a per-preset one: every effect's own
 * `--kui-reveal-duration`-style value in `kui.presets` would flatten to one number.
 *
 * Consuming `var(--kui-x, <admin fallback>)` at the use site (kuinetic-base.css) gives the
 * opposite guarantee for free: when the vendor bundle is present and sets a value, it wins; when
 * it is absent, the admin scale applies. The regression test pins that no `--kui-*` is declared
 * here, so this cannot silently regress into a flattening override.
 *
 * Dark mode needs no second block: every colour alias reads a theme token that each admin theme
 * already redeclares per scheme.
 */
:root {
  /* The motion scale: the three durations the admin's own transitions use by hand today
     (0.14s controls, 0.2s panels and the mobile sheet, 0.4s confirms and toast lifetimes). */
  --tovu-kui-duration-fast: 140ms;
  --tovu-kui-duration: 200ms;
  --tovu-kui-duration-slow: 400ms;

  /* Easing names, not new curves: kUInetic resolves a named easing through `--kui-ease-<name>`,
     and the browser already knows these two keywords. */
  --tovu-kui-ease-out: ease-out;
  --tovu-kui-ease-in-out: ease-in-out;

  /* Stagger step for lists (menus, plugin rows) that join the system in a later slice. */
  --tovu-kui-stagger: 30ms;

  /* Shape and colour inputs for kUInetic's component presets, read with the same
     `var(--kui-x, var(--tovu-kui-x))` direction the base layer documents. */
  --tovu-kui-radius: var(--r-md);
  --tovu-kui-accent: var(--primary);
  --tovu-kui-accent-ink: var(--primary-ink);
  --tovu-kui-track: var(--border-strong);
  --tovu-kui-thumb: var(--surface);
}
```

### apps/admin/src/styles/kuinetic-base.css (new)
```css
/**
 * @file The kUInetic base layer for the admin: the opt-in contract, the motion policy, and the
 * first host surfaces that read the shared motion scale (`kuinetic-tokens.css`).
 *
 * Three rules hold for everything here:
 * 1. Opt-in only. Nothing paints a kUInetic component on its own; a surface joins by carrying the
 *    vendor's own `data-kui` attribute, so the runtime (when it is loaded) scans exactly what the
 *    admin marked and nothing else.
 * 2. Host CSS styles plain `jini-*` class names; no Jini markup or class name changes (owner rule).
 *    These are ordinary host rules beside the ones already in `styles.css`.
 * 3. Never block a flow. Motion is decoration: every rule is a duration/easing read, never a
 *    display, visibility or layout change.
 */

/* Motion is a preference, not a default. kUInetic's own policy layer does this once its bundle
   loads; the admin states it itself because marked surfaces can render before that, and because
   the OS setting must win even if the bundle is never loaded. `data-kui-rm` is the vendor's
   per-element opt-out and keeps its meaning. */
@media (prefers-reduced-motion: reduce) {
  [data-kui],
  [data-kui-rm] {
    animation-duration: 1ms !important;
    animation-delay: 0ms !important;
    transition-duration: 1ms !important;
  }
}

/* Printing never animates, whatever the preference. */
@media print {
  [data-kui] { animation: none !important; }
}

/* --- Surface 1: toasts ---
   The one transient notice every screen shares. `styles.css` already draws it and owns its
   keyframes; only the timing moves onto the scale, so a theme or a future density setting moves
   it with everything else. The vendor's own name is read first: if the kUInetic bundle is loaded
   and an effect sets it, that value wins. */
.jini-toast {
  animation-duration: var(--kui-toast-slide-in-duration, var(--tovu-kui-duration-fast));
  animation-timing-function: var(--kui-ease-out, var(--tovu-kui-ease-out));
}
.jini-toast.leaving {
  animation-duration: var(--kui-toast-slide-out-duration, var(--tovu-kui-duration-fast));
}

/* --- Surface 2: the Dashboard ---
   The landing screen: its stat tiles animate on hover and the "Recently updated" caret turns on
   toggle. Both are retimed, neither is restyled. */
.dash-stat {
  transition-duration: var(--tovu-kui-duration-fast);
}
.dash-panel-caret {
  transition-duration: var(--tovu-kui-duration-fast);
  transition-timing-function: var(--tovu-kui-ease-out);
}

/* --- Surface 3: the active theme card's border beam ---
   Themes is where an operator judges the design system itself, and this is the admin's one
   long-running animation. The 4.26s cadence is an owner-tuned value (three sweeps then still, for
   idle CPU), so the fallback keeps it exactly; the scale only takes over once it names a value. */
.theme-card.active::before {
  animation-duration: var(--kui-beam-border-duration, 4.26s);
  animation-timing-function: var(--kui-ease-in-out, var(--tovu-kui-ease-in-out));
}
```

### apps/admin/src/__tests__/unit/kuinetic-tokens-css.unit.test.ts (new)
```ts
/**
 * @file Pins the kUInetic adoption boundary in the admin's CSS. Text assertions, like the other
 * CSS regression tests here (`styles/__tests__/term-picker-css.unit.test.ts`): jsdom cannot
 * resolve a cascade layer or a custom property, so the thing worth guarding is what the files
 * say, not what a fake DOM computes.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function read(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

const styles = read("../../styles.css");
const tokens = read("../../styles/kuinetic-tokens.css");
const base = read("../../styles/kuinetic-base.css");

/** Declarations only: comments in these files quote CSS (and each other) heavily. */
function declarations(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("kUInetic adoption in the admin CSS", () => {
  it("loads the token bridge and the base layer after the installed themes", () => {
    const at = (needle: string) => styles.indexOf(needle);
    const tokensImport = "@import './styles/kuinetic-tokens.css';";
    const baseImport = "@import './styles/kuinetic-base.css';";
    expect(at(tokensImport)).toBeGreaterThan(at("@import './admin-themes/classic/admin.css';"));
    expect(at(baseImport)).toBeGreaterThan(at(tokensImport));
    // @import must stay ahead of every ordinary rule.
    expect(at(baseImport)).toBeLessThan(at("\n:root {"));
  });

  it("never declares a kUInetic or Jini token of its own", () => {
    const declared = declarations(tokens) + declarations(base);
    // An unlayered --kui-* declaration would outrank the vendor's layered presets and flatten them.
    expect(declared).not.toMatch(/^\s*--kui-[\w-]+\s*:/m);
    // The Jini contract is not this bridge's to redefine.
    expect(declared).not.toMatch(/^\s*--jini-[\w-]+\s*:/m);
    expect(declarations(tokens)).toMatch(/^\s*--tovu-kui-duration-fast\s*:/m);
  });

  it("introduces no palette of its own", () => {
    expect(declarations(tokens)).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab)\(/i);
  });

  it("keeps motion a preference and never prints an animation", () => {
    const css = declarations(base);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(css).toMatch(/@media print/);
    expect(css).toMatch(/animation: none !important/);
  });

  it("puts the three first surfaces on the scale", () => {
    for (const selector of [".jini-toast {", ".dash-stat {", ".theme-card.active::before {"]) {
      expect(declarations(base)).toContain(selector);
    }
  });
});
```

3. OPEN QUESTIONS
- Where may the admin load the vendor runtime from? The bundle supplied lives in the starter theme's ORIGINALS catalogue (`content/themes/__original-themes__/...`), which the admin's `/theme-assets/{themeId}/...` route does not serve. Options: copy it into `apps/admin`'s own public assets, expose a dedicated admin route, or keep the runtime out of admin entirely. Slice 2 depends on this decision.
- Does the owner want kUInetic's JS runtime in the admin at all, or only its token language and CSS presets? The bundle is 513KB, self-starting, and installs a document-wide observer; adopting it globally conflicts with the admin's reduced-motion and performance posture unless it stays opt-in per surface.
- I assumed the highest-traffic surfaces are Toasts, Dashboard and Themes. If "high-traffic" means Posts/Pages editors or the assistant dock instead, the same three rules move to those classes with no architectural change.
- Dark mode is assumed to need no separate kUInetic mapping, since every alias reads a theme token that each admin theme already redeclares per scheme. Confirm if a kUInetic component ever expects its own scheme attribute rather than inherited CSS values.
- Licensing: the vendor folder already carries the MIT LICENSE. If any part is copied into `apps/admin`, that licence file should travel with it.
- Remaining slices and their files:
  - Slice 2 (runtime): `apps/admin/src/lib/kuinetic-runtime.ts`, `apps/admin/src/lib/kuinetic-runtime.hooks.ts`, `apps/admin/src/__tests__/unit/kuinetic-runtime.unit.test.ts`, plus one opt-in surface (`features/dashboard/index.ts` or `styles/kuinetic-base.css`).
  - Slice 3 (component mapping): `apps/admin/src/styles/kuinetic-components.css` (buttons, row menus, tab bars, dialogs), its CSS twin test, and `styles.css`'s import line.
  - Slice 4 (dark-mode parity and preview): `apps/admin/src/integrations/jini-admin/consent-screen.css`-style per-surface parity checks, the theme-preview iframe, and removal of any animation CSS the vendor now owns.</design>


Do this:
1. JUDGE first, against the real code (read the files it touches and their callers): is each part correct, does it fit existing patterns, does it duplicate an existing helper, is it over-engineered, are paths/APIs real (check node_modules/@jini-ai/*/dist for Jini APIs)? Write a verdict per file: APPLY / APPLY-WITH-CHANGES / REJECT, one line why.
2. APPLY the good parts. Treat the diffs as a draft: adapt them to the real code rather than forcing them. Fix anything wrong. Keep the change minimal; no re-export shims; plain-language user messages; short why-comments.
3. Tests: keep/adjust the architect's tests so they would fail without the change. Do NOT run full test suites (CI runs them). You may run oxlint, the typecheck, and the single new/changed test files.
4. If the feature needs something from Jini that is not published, do not patch node_modules: list it.

Final message: (1) verdict table; (2) files changed; (3) what is left of the feature (next slices); (4) Jini asks; (5) risks the coordinator should check in review.

Note: Owner rules: redesigns keep the existing theme and design-system tokens; plain jini- class names stay and host CSS styles them; never patch @jini-ai CSS. Land slice 1 only (tokens + base layer + 2-3 high-traffic surfaces), with motion respecting prefers-reduced-motion. If kUInetic needs a JS runtime in admin, load it from the vendored copy, never a CDN. When done, commit and push your branch to origin as codex/kuinetic-22 (no PR).
