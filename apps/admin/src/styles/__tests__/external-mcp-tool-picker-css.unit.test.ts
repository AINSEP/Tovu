import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * @file Static CSS-source regression test for `styles/external-mcp-tool-picker.css` — the same
 * pattern `styles/__tests__/see-more-css.unit.test.ts` uses, for the same reason: this suite runs
 * under `environment: "jsdom"` with `css: false` (`vitest.config.ts`), so a component test's
 * `getByText` assertion passes whether or not a control is actually legible, and jsdom has no real
 * layout engine regardless.
 *
 * This pins the two properties that failed silently on the sibling settings card (Jini `b82cbe95`):
 * a control that declares `background`/`border` but not `color` loses only `color` back to this
 * app's global `button { background: var(--primary); color: var(--primary-ink); }` reset
 * (`styles.css:279`), which reads as invisible near-white-on-near-white text rather than a crash —
 * and the two layout properties (`max-height`/`overflow-y` on the scroll container, `overflow-wrap`
 * on long-content rows) that jsdom cannot verify through a rendered component at all.
 */

const CSS_PATH = path.resolve(__dirname, "../external-mcp-tool-picker.css");

/** Strips `/* ... *\/` comments, the same well-formed-comment-only removal `see-more-css.unit.test.ts`
 *  documents the reasoning for — a real parser's error-recovery rules are not relevant here since
 *  this file has no unterminated comments, but stripping only balanced ones keeps this function
 *  honest about that rather than assuming it.
 *  @complexity O(n) over the input length. */
function stripComments(css: string): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    if (css[i] !== "/" || css[i + 1] !== "*") {
      out += css[i];
      i++;
      continue;
    }
    const end = css.indexOf("*/", i + 2);
    i = end === -1 ? css.length : end + 2; // unterminated comment: swallow to EOF, same as a real parser
  }
  return out;
}

interface RuleBlock {
  selector: string;
  body: string;
}

/** Every top-level `selector { ...declarations... }` block, in source order. This stylesheet has no
 *  at-rules or nested blocks, so a flat brace-matched split is sufficient — same simplifying
 *  assumption `see-more-css.unit.test.ts`'s own `extractRulePreludes` makes for its (also flat)
 *  stylesheet.
 *  @complexity O(n) over the input length. */
function ruleBlocks(css: string): RuleBlock[] {
  const stripped = stripComments(css);
  const blocks: RuleBlock[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(stripped)) !== null) {
    blocks.push({ selector: match[1]!.trim(), body: match[2]! });
  }
  return blocks;
}

/** A rule matches when `selector` is the whole selector or one entry of its comma list, because the
 *  global stylesheet now pairs each legacy class with its `jini-*` twin (`.btn-secondary, .jini-btn-secondary`). */
function findRule(blocks: RuleBlock[], selector: string): RuleBlock | undefined {
  return blocks.find((block) => block.selector === selector || block.selector.split(",").some((entry) => entry.trim() === selector));
}

function declarations(block: RuleBlock): Record<string, string> {
  return Object.fromEntries(block.body.split(";").filter((entry) => entry.includes(":")).map((entry) => {
    const colon = entry.indexOf(":");
    return [entry.slice(0, colon).trim(), entry.slice(colon + 1).trim()];
  }));
}

describe("styles/external-mcp-tool-picker.css", () => {
  const blocks = ruleBlocks(readFileSync(CSS_PATH, "utf8"));

  // Selectors the global `button` reset would otherwise win `color` on if any of these declared
  // `background`/`border` without it — see this file's header.
  const CONTROL_SELECTORS = [
    [".jini-external-mcp-tool-actions button", "var(--primary-ink)"],
    [".jini-external-mcp-tool-actions .btn-secondary", "var(--fg-2)"],
    [".jini-external-mcp-tool-enable", "var(--fg)"],
    [".jini-external-mcp-tool-row[data-locked] .jini-external-mcp-tool-enable", "var(--faint)"],
    [".jini-external-mcp-tool-write", "var(--fg)"],
    // `ExternalMcpSourceRow`'s own per-server "Tools" trigger (2026-09-10) — a bare `<button>`,
    // subject to the same global reset as every other control pinned above.
    [".external-mcp-source-tools-open", "var(--fg-2)"],
    // "Use a saved connection on this Mac" (Jini's `ExternalMcpSharedChoice`, bare `<button>`s):
    // outline, not the global filled primary.
    [".jini-external-mcp-shared-choice button", "var(--fg-2)"],
    // The 2026-10-13 redesign's own bare/ghost buttons: the × close and the toolbar's
    // select all / none / Refresh.
    [".jini-external-mcp-tools-modal-close", "var(--muted)"],
    [".jini-external-mcp-tool-toolbar .btn-ghost", "var(--fg-2)"],
    [".jini-external-mcp-tool-row .see-more .jini-external-mcp-tool-description-toggle", "var(--link)"],
  ];

  it.each(CONTROL_SELECTORS)("%s declares its legible color explicitly", (selector, color) => {
    const block = findRule(blocks, selector);
    expect(block, `no rule found for selector: ${selector}`).toBeDefined();
    expect(block!.body).toMatch(/(?:^|;|\s)color\s*:/);
    expect(declarations(block!).color).toBe(color);
  });

  it("lays the panel out as one head row and one grey box per server, with Tools inside it (owner 2026-12-15)", () => {
    // Subtitle left, "Add server" right, icon and label spaced apart.
    expect(declarations(findRule(blocks, ".external-mcp-head")!)).toMatchObject({ display: "flex", "justify-content": "space-between" });
    expect(declarations(findRule(blocks, ".external-mcp-add-button")!)).toMatchObject({ display: "inline-flex", gap: "0.4rem" });
    // The subtitle's default `<p>` margin was the big empty gap under the tabs.
    expect(declarations(findRule(blocks, ".external-mcp-subtitle")!)).toMatchObject({ margin: "0" });
    // The row is the grey box at every width and the published card inside it is borderless; the
    // card's class is `jini-ui-source-config-item-card` — the unprefixed name matched nothing.
    const row = declarations(findRule(blocks, ".external-mcp-source-row")!);
    expect(row.background).toBeDefined();
    expect(row.border).toBeDefined();
    expect(declarations(findRule(blocks, ".external-mcp-source-row .jini-ui-source-config-item-card")!)).toMatchObject({ border: "0", background: "transparent" });
    expect(findRule(blocks, ".external-mcp-source-row .source-config-item-card")).toBeUndefined();
    // Built-in rows have no Remove button, so their head needs the height set on the published class.
    expect(declarations(findRule(blocks, ".external-mcp-builtin-card .jini-ui-source-config-item-card-head")!)).toMatchObject({ "min-height": "calc(26px + 20px)" });
    // The shared-choice row sits under the box with its own gap, not jammed against it.
    expect(declarations(findRule(blocks, ".jini-external-mcp-shared-choice")!)).toMatchObject({ display: "flex", "margin-top": "0.75rem" });
  });

  it("styles the empty list like the admin's empty state and the save status as a quiet pill", () => {
    for (const [selector, expected] of [
      [".external-mcp-empty", { display: "flex", "flex-direction": "column", "text-align": "center", color: "var(--muted)" }],
      [".external-mcp-empty-title", { margin: "0", color: "var(--fg)", "font-weight": "600" }],
      [".external-mcp-empty-hint", { margin: "0", color: "var(--muted)" }],
      [".external-mcp-save-pill", { display: "inline-block", color: "var(--muted)", background: "var(--surface-3)", "border-radius": "var(--r-pill)" }],
    ] as const) {
      const block = findRule(blocks, selector);
      expect(block, selector).toBeDefined();
      expect(declarations(block!), selector).toMatchObject(expected);
    }
  });

  it("keeps warning badges, locked rows and zero grants visually distinct", () => {
    for (const [selector, expected] of [
      // "Writes" is a quiet neutral badge since the 2026-10-13 redesign; Destructive keeps danger.
      [".jini-external-mcp-tool-badge", { color: "var(--muted)", background: "var(--surface-2)" }],
      ['.jini-external-mcp-tool-badge[data-tone="danger"]', { color: "var(--danger)", background: "var(--danger-bg)" }],
      ['.jini-external-mcp-tool-badge[data-tone="warning"]', { color: "var(--warning)", background: "var(--warning-bg)" }],
      [".jini-external-mcp-tool-lock", { color: "var(--danger)" }],
      [".jini-external-mcp-tool-count[data-zero]", { color: "var(--danger)", "font-weight": "600" }],
      [".jini-external-mcp-tool-row", { color: "var(--fg)" }],
      [".jini-external-mcp-tool-row[data-locked]", { background: "var(--surface-2)" }],
    ] as const) {
      const block = findRule(blocks, selector);
      expect(block, selector).toBeDefined();
      expect(declarations(block!), selector).toMatchObject(expected);
    }
  });

  it("pairs action text with the global primary and secondary button backgrounds", () => {
    const globalBlocks = ruleBlocks(readFileSync(path.resolve(__dirname, "../../styles.css"), "utf8"));
    const primary = globalBlocks.find((block) => block.selector.split(",").some((selector) => selector.trim() === "button"));
    expect(primary).toBeDefined();
    expect(declarations(primary!)).toMatchObject({ background: "var(--primary)", color: "var(--primary-ink)" });
    const action = findRule(blocks, ".jini-external-mcp-tool-actions button")!;
    expect(declarations(action).background ?? declarations(primary!).background).toBe("var(--primary)");
    // The shared `.btn-secondary, .jini-btn-secondary, .btn-ghost, …` base rule comes first; the
    // fill and text colour are set by the later rule scoped to the secondary pair, which wins the cascade.
    const secondary = globalBlocks.filter((block) => block.selector.split(",").some((entry) => entry.trim() === ".btn-secondary") && "background" in declarations(block)).at(-1);
    expect(secondary).toBeDefined();
    // Classic maps --jini-theme-control-bg to var(--surface), so the rendered fill is unchanged.
    expect(declarations(secondary!)).toMatchObject({ background: "var(--jini-control-bg)", color: "var(--fg-2)" });
    const secondaryAction = findRule(blocks, ".jini-external-mcp-tool-actions .btn-secondary")!;
    expect(declarations(secondaryAction).background ?? declarations(action).background ?? declarations(secondary!).background).toBe("var(--jini-control-bg)");
  });

  it("the tool list is the dialog's one scroller, bounded by a fixed-height flex column — the live higgsfield connection advertises 157 tools", () => {
    expect(declarations(findRule(blocks, ".jini-external-mcp-tool-list")!)).toMatchObject({ flex: "1 1 auto", "min-height": "0", "overflow-y": "auto" });
    expect(declarations(findRule(blocks, ".external-mcp-tool-picker")!)).toMatchObject({ display: "flex", "flex-direction": "column", "min-height": "0" });
    expect(declarations(findRule(blocks, ".jini-external-mcp-tools-modal-body")!)).toMatchObject({ display: "flex", "min-height": "0" });
    expect(declarations(findRule(blocks, ".jini-external-mcp-tools-modal")!)).toMatchObject({ height: "min(46rem, 85vh)", overflow: "hidden" });
  });

  it("long tool names and descriptions wrap instead of clipping or truncating", () => {
    for (const selector of [".jini-external-mcp-tool-name", ".jini-external-mcp-tool-description"]) {
      const block = findRule(blocks, selector);
      expect(block, `no rule found for selector: ${selector}`).toBeDefined();
      expect(block!.body).toMatch(/overflow-wrap\s*:\s*anywhere/);
      expect(block!.body).not.toMatch(/text-overflow\s*:\s*ellipsis/);
      expect(block!.body).not.toMatch(/overflow\s*:\s*hidden/);
      expect(block!.body).not.toMatch(/white-space\s*:\s*nowrap/);
      const values = declarations(block!);
      expect(values["overflow-wrap"]).toBe("anywhere");
      expect(["normal", "pre-wrap", "pre-line", "break-spaces"]).toContain(values["white-space"] ?? "normal");
      for (const property of ["overflow", "overflow-x"]) {
        expect(["hidden", "clip"]).not.toContain(values[property]);
      }
    }
  });
});
