import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "postcss";
import { describe, expect, it } from "vitest";
import { effectiveDeclarationsFor } from "../../__tests__/unit/css-declarations.test-helper";

// Check the base rule and each responsive override separately. These source guards cannot
// prove layout, inherited direction or the mask's appearance in embedded Chromium.
const styles = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
const editor = readFileSync(resolve(process.cwd(), "src/styles/editor.css"), "utf8");
const tokens = readFileSync(resolve(process.cwd(), "src/styles/access-tokens.css"), "utf8");
const narrow = "container admin-content (max-width: 620px)";
const splitNarrow = "container (max-width: 620px)";
const agentNarrow = "container agent-plugin-list (max-width: 560px)";
const pluginNarrow = "container plugin-list (max-width: 700px)";
const phone = "media (max-width: 640px)";

function declarationsFor({ source = styles, selector, context = "" }: {
  source?: string; selector: string; context?: string;
}, _optional = {}) {
  const matches: string[] = [];
  parse(source).walkRules((rule) => {
    const parent = rule.parent;
    const ruleContext = parent?.type === "atrule" ? `${parent.name} ${parent.params}` : "";
    if (rule.selectors.includes(selector) && ruleContext === context) matches.push(rule.toString());
  });
  expect(matches, `${selector} in ${context || "base rules"}`).toHaveLength(1);
  return effectiveDeclarationsFor(matches[0]!, selector);
}

describe("editor and theme headers follow reading direction", () => {
  it.each([
    ".page-header-split .page-header-lead > .btn-secondary",
    ".page-header-split .page-header-lead > .jini-btn-secondary",
    ".jini-page-header-split .jini-page-header-lead > .jini-btn-secondary",
  ])("keeps %s at the leading gutter and points its back arrow toward inline start", (selector) => {
    const button = declarationsFor({ selector });
    expect(button).toContain("margin-inline-start: -10px;");
    expect(button).not.toContain("margin-left:");
    expect(button).toContain("width: 40px;");
    expect(button).toContain("height: 40px;");
    expect(declarationsFor({ selector: `${selector}::before` })).toContain('content: "\\2190";');
    expect(declarationsFor({ selector: `${selector}:dir(rtl)::before` })).toContain('content: "\\2192";');
  });

  it.each([
    ".page-header-split .page-header-text",
    ".jini-page-header-split .jini-page-header-text",
  ])("aligns %s at text start only when the split header narrows", (selector) => {
    expect(declarationsFor({ selector })).toContain("text-align: center;");
    const rule = declarationsFor({ selector, context: splitNarrow });
    expect(rule).toContain("text-align: start;");
    expect(rule).not.toContain("text-align: left;");
  });

  it.each([
    { source: editor, selector: ".content-editor-header > .content-editor-back" },
    { source: styles, selector: ".theme-explore-header.page-header > .theme-explore-back" },
  ])("mirrors the icon and gutter of $selector without flipping its hit area", ({ source, selector }) => {
    const button = declarationsFor({ source, selector });
    expect(button).toContain("margin-inline-start: -0.35rem;");
    expect(button).not.toContain("margin-left:");
    expect(declarationsFor({ source, selector: `${selector}:dir(rtl) > svg` })).toContain("transform: scaleX(-1);");
  });

  it("pushes theme actions to inline end and resets the same margin in the three-column header", () => {
    expect(declarationsFor({ selector: ".theme-explore-header-actions" })).toContain("margin-inline-start: auto;");
    expect(declarationsFor({ selector: ".theme-explore-header.page-header > .theme-explore-header-actions" }))
      .toContain("margin-inline-start: 0;");
    expect(declarationsFor({ selector: ".theme-card-icon-actions" })).toContain("margin-inline-start: auto;");
    const link = declarationsFor({ selector: ".themes-header-side > a" });
    expect(link).toContain("inset-inline-end: 0;");
    expect(link).not.toMatch(/(?:^|\s)right:/);
  });

  it.each([
    { source: styles, selector: ".editor-title-row .editor-title" },
    { source: styles, selector: ".jini-editor-title-row .jini-editor-title" },
    { source: editor, selector: ".content-editor-header .content-editor-title" },
  ])("fades $selector toward the trailing edge and retains its focus colour", ({ source, selector }) => {
    expect(declarationsFor({ source, selector })).toContain("border-image: linear-gradient(to right, var(--border) 65%, transparent) 1;");
    expect(declarationsFor({ source, selector: `${selector}:dir(rtl)` }))
      .toContain("border-image: linear-gradient(to left, var(--border) 65%, transparent) 1;");
    expect(declarationsFor({ source, selector: `${selector}:dir(rtl):focus` }))
      .toContain("border-image: linear-gradient(to left, var(--accent-text) 65%, transparent) 1;");
  });
});

describe("editor details keep their leading indentation", () => {
  it("keeps the editor ID divider and narrow reset on the same logical edge", () => {
    const base = declarationsFor({ selector: ".editor-id" });
    expect(base).toContain("margin-inline-start: 0.5rem;");
    expect(base).toContain("padding-inline-start: 1rem;");
    expect(base).toContain("border-inline-start: 1px solid var(--border);");
    expect(base).not.toMatch(/(?:margin|padding|border)-(?:left|right):/);
    const reset = declarationsFor({ selector: ".editor-id", context: narrow });
    expect(reset).toContain("margin-inline-start: 0;");
    expect(reset).toContain("padding-inline-start: 0.75rem;");
    expect(reset).not.toMatch(/(?:margin|padding)-(?:left|right):/);
  });

  it("indents advanced menu fields and prose blockquotes at inline start", () => {
    const advanced = declarationsFor({ source: editor, selector: ".jini-menu-item-advanced-fields" });
    expect(advanced).toContain("padding-inline-start: 0.9rem;");
    expect(advanced).toContain("border-inline-start: 2px solid var(--border);");
    expect(advanced).not.toMatch(/(?:padding|border)-left:/);
    const quote = declarationsFor({ selector: ".editor-body .tiptap blockquote" });
    expect(quote).toContain("padding-inline-start: 1rem;");
    expect(quote).toContain("border-inline-start: 3px solid var(--border-strong);");
    expect(quote).not.toMatch(/(?:padding|border)-left:/);
  });

  it("spaces embed controls after their label or preview", () => {
    expect(declarationsFor({ selector: ".embed-insert-menu" })).toContain("margin-inline-start: var(--space-2);");
    expect(declarationsFor({ selector: ".widget-embed-node__actions" })).toContain("margin-inline-start: 12px;");
  });
});

describe("Access Tokens aligns the icon, disclosure and nested fields", () => {
  it("reserves search space at the same inline start as the search icon", () => {
    const input = declarationsFor({ source: tokens, selector: ".access-tokens-search-input" });
    expect(input).toContain("padding-inline-start: 2.25rem;");
    expect(input).not.toContain("padding-left:");
    const icon = declarationsFor({ source: tokens, selector: ".access-tokens-search-icon" });
    expect(icon).toContain("inset-inline-start: 0.7rem;");
    expect(icon).not.toMatch(/(?:^|\s)left:/);
  });

  it("keeps the custom-provider button and disclosure at inline end", () => {
    for (const selector of [".access-tokens-add-custom-button", ".access-tokens-row-summary-expand"]) {
      const rule = declarationsFor({ source: tokens, selector });
      expect(rule).toContain("margin-inline-start: auto;");
      expect(rule).not.toContain("margin-left:");
    }
    expect(declarationsFor({ source: tokens, selector: ".access-tokens-field-label-meta" }))
      .toContain("margin-inline-start: var(--space-2);");
  });

  it("aligns fields, actions, chips and warnings under the provider name", () => {
    for (const selector of [".access-tokens-row-fields", ".access-tokens-row-actions", ".access-tokens-row > .field", ".access-tokens-row > .save-warning"]) {
      const rule = declarationsFor({ source: tokens, selector });
      expect(rule).toContain("padding-inline-start: calc(1.75rem + var(--space-3));");
      expect(rule).not.toContain("padding-left:");
    }
    for (const selector of [".access-tokens-row-fields-top", ".access-tokens-row-actions-top"]) {
      const rule = declarationsFor({ source: tokens, selector });
      expect(rule).toContain("padding-inline-start: 0;");
      expect(rule).not.toContain("padding-left:");
    }
  });
});

describe("plugin rows mirror their summary and action columns together", () => {
  it.each([
    { prefix: "jini-agent-plugin", context: agentNarrow, endPadding: "14px", bottomPadding: "9px", border: "--jini-border" },
    { prefix: "jini-plugin", context: pluginNarrow, endPadding: "12px", bottomPadding: "10px", border: "--border" },
  ])("keeps $prefix gutters, dividers and detail indentation on their logical edges", ({ prefix, context, endPadding, bottomPadding, border }) => {
    const main = declarationsFor({ selector: `.${prefix}-row-main` });
    expect(main).toContain("padding-inline-end: 14px;");
    expect(main).not.toContain("padding: 0 14px 0 0;");
    const summary = declarationsFor({ selector: `.${prefix}-row-summary` });
    expect(summary).toContain("padding-inline: 17px 8px;");
    expect(summary).toContain("text-align: start;");
    expect(summary).not.toContain("padding: 13px 8px 13px 17px;");
    const actions = declarationsFor({ selector: `.${prefix}-row-actions` });
    expect(actions).toContain("margin-inline-start: auto;");
    expect(actions).toContain("padding-inline-start: 14px;");
    expect(actions).toContain(`border-inline-start: 1px solid var(${border});`);
    expect(actions).not.toMatch(/(?:margin|padding|border)-left:/);
    const detail = declarationsFor({ selector: `.${prefix}-row-detail` });
    expect(detail).toContain("padding-block: 2px 16px;");
    expect(detail).toContain("padding-inline: 63px 17px;");
    expect(detail).not.toContain("padding: 2px 17px 16px 63px;");
    const wrapped = declarationsFor({ selector: `.${prefix}-row-main`, context });
    expect(wrapped).toContain(`padding-inline-end: ${endPadding};`);
    expect(wrapped).toContain(`padding: 0 0 ${bottomPadding};`);
    expect(declarationsFor({ selector: `.${prefix}-row-actions`, context })).toContain("border-inline-start: none;");
  });

  it("keeps agent Manage, state, rail and narrow detail resets in flow", () => {
    expect(declarationsFor({ selector: ".jini-agent-plugin-row-manage" })).toContain("margin-inline-start: auto;");
    const selector = ".jini-agent-plugin-row-manage + .jini-agent-plugin-row-actions";
    expect(declarationsFor({ selector })).toContain("margin-inline-start: 0;");
    expect(declarationsFor({ selector, context: agentNarrow })).toContain("margin-inline-start: auto;");
    for (const context of ["", agentNarrow]) {
      expect(declarationsFor({ selector: ".jini-agent-plugin-state", context })).toContain("text-align: end;");
    }
    const rail = declarationsFor({ selector: ".jini-agent-plugin-row::before" });
    expect(rail).toContain("inset-inline-start: 0;");
    expect(rail).toContain("inset-block: 0;");
    expect(rail).not.toMatch(/(?:^|\s)inset:/);
    expect(declarationsFor({ selector: ".jini-agent-plugin-row-summary", context: agentNarrow })).toContain("padding-inline: 17px 8px;");
    expect(declarationsFor({ selector: ".jini-agent-plugin-row-detail", context: agentNarrow })).toContain("padding-inline-start: 17px;");
    expect(declarationsFor({ selector: ".jini-agent-plugin-detail-description ul" })).toContain("padding-inline-start: 1.2em;");
  });

  it("indents plugin failure lists from inline start", () => {
    const errors = declarationsFor({ selector: ".jini-plugin-errors" });
    expect(errors).toContain("padding-inline-start: 1rem;");
    expect(errors).not.toContain("padding-left:");
  });

  it.each(["jini-agent-plugin", "jini-plugin"])("points a collapsed %s chevron into the flow and an expanded one down", (prefix) => {
    expect(declarationsFor({ selector: `.${prefix}-row-summary:dir(rtl):not([aria-expanded="true"]) .${prefix}-chevron-glyph` }))
      .toContain("transform: scaleX(-1);");
    expect(declarationsFor({ selector: `.${prefix}-row-summary[aria-expanded="true"] .${prefix}-chevron-glyph` }))
      .toContain("transform: rotate(90deg);");
  });
});

describe("scroll strips fade at the trailing edge", () => {
  it.each([
    { selector: ".jini-admin-layout:not(.wraps-tabs) .tab-bar", context: phone, padding: "32px" },
    { selector: ".jini-admin-layout:not(.wraps-tabs) .settings-ui-section .jini-tabbed-dialog--inline .jini-tabbed-dialog-sidebar", context: narrow, padding: "32px" },
    { selector: ".jini-admin-layout:not(.wraps-tabs) .jini-settings-ui-section .jini-tabbed-dialog--inline .jini-tabbed-dialog-sidebar", context: narrow, padding: "32px" },
    { selector: ".jini-admin-layout .page:is(.ai-assistant-page, .observability-page) .settings-ui-section .jini-tabbed-dialog--inline .jini-tabbed-dialog-sidebar", context: narrow, padding: "0" },
    { selector: ".jini-admin-layout.wraps-tabs .page:is(.ai-assistant-page, .observability-page) .settings-ui-section .jini-tabbed-dialog--inline .jini-tabbed-dialog-sidebar", context: narrow, padding: "0" },
  ])("keeps $selector padding and fade together in $context", ({ selector, context, padding }) => {
    const strip = declarationsFor({ selector, context });
    expect(strip).toContain(`padding-inline-end: ${padding};`);
    expect(strip).not.toContain("padding-right:");
    expect(strip).toContain("mask-image: linear-gradient(to right, #000 0, #000 calc(100% - 32px), transparent);");
    expect(declarationsFor({ selector: `${selector}:dir(rtl)`, context }))
      .toContain("mask-image: linear-gradient(to left, #000 0, #000 calc(100% - 32px), transparent);");
  });
});

describe("deployment credentials follow the step marker", () => {
  it("indents expanded fields and narrow verification controls from inline start", () => {
    for (const selector of [".deployment-step-done .deployment-credential-fields", ".deployment-step-done .deployment-action"]) {
      const rule = declarationsFor({ selector });
      expect(rule).toContain("padding-inline-start: calc(1.75rem + var(--space-3));");
      expect(rule).not.toContain("padding-left:");
    }
    const verify = declarationsFor({ selector: ".deployment-step-summary > .deployment-step-verify", context: narrow });
    expect(verify).toContain("margin-inline-start: calc(1.75rem + var(--space-3));");
    expect(verify).not.toContain("margin-left:");
    expect(declarationsFor({ selector: ".deployment-step-summary-action", context: narrow })).toContain("margin-inline-start: auto;");
  });
});
