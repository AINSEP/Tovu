import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "postcss";
import { describe, expect, it } from "vitest";
import { effectiveDeclarationsFor } from "../../__tests__/unit/css-declarations.test-helper";

// jsdom cannot lay out logical properties. Check each breakpoint separately so a phone reset
// cannot conceal a physical desktop declaration; inherited/nested directions need cloud Chrome.
const styles = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
const editor = readFileSync(resolve(process.cwd(), "src/styles/editor.css"), "utf8");
const pages = readFileSync(resolve(process.cwd(), "src/styles/pages.css"), "utf8");
const forms = readFileSync(resolve(process.cwd(), "src/styles/forms.css"), "utf8");
const media = readFileSync(resolve(process.cwd(), "src/styles/media.css"), "utf8");
const assistant = readFileSync(resolve(process.cwd(), "src/styles/assistant.css"), "utf8");
const narrow = "container admin-content (max-width: 620px)";
const phone = "media (max-width: 640px)";
const drawer = "media (max-width: 900px)";

function declarationsFor({ source = styles, selector, context = "" }: {
  source?: string; selector: string; context?: string;
}, _optional = {}) {
  const matches: string[] = [];
  parse(source).walkRules((rule) => {
    const parent = rule.parent;
    const ruleContext = parent?.type === "atrule" ? `${parent.name} ${parent.params}` : "";
    if (rule.selectors.includes(selector) && ruleContext === context) matches.push(rule.toString());
  });
  expect(matches.length, `${selector} in ${context || "base rules"}`).toBeGreaterThan(0);
  // Typography and layout can share a selector in separate rules. Read their cascade within
  // this breakpoint, preserving later declarations and !important through the shared helper.
  return effectiveDeclarationsFor(matches.join("\n"), selector);
}

describe("navigation follows the control's inherited direction", () => {
  it("keeps the sidebar divider, heading and status badges on their flow edges", () => {
    const nav = declarationsFor({ selector: ".cms-nav" });
    expect(nav).toContain("border-inline-end: var(--jini-border-width, 1px) solid var(--jini-rail-border, var(--jini-panel-border));");
    expect(nav).not.toMatch(/border-(?:left|right):/);
    expect(declarationsFor({ selector: ".cms-group-toggle" })).toContain("text-align: start;");
    const badge = declarationsFor({ selector: ".cms-item .soon" });
    expect(badge).toContain("margin-inline-start: auto;");
    expect(badge).not.toContain("margin-left:");
    expect(declarationsFor({ selector: ".jini-agent-plugin-row-maturity .soon" })).toContain("margin-inline-start: 0;");
  });

  it("keeps the selection marker against the leading gutter at every sidebar width", () => {
    const marker = declarationsFor({ selector: ".cms-item.active::before" });
    expect(marker).toContain("inset-inline-start: -12px;");
    expect(marker).toContain("border-start-end-radius: 3px;");
    expect(marker).toContain("border-end-end-radius: 3px;");
    expect(marker).not.toMatch(/(?:^|\s)left:|border-radius:/);
    for (const [selector, context, offset] of [
      [".cms-nav.is-rail .cms-item.active::before", "media (min-width: 901px)", "-8px"],
      [".cms-nav .cms-item.active::before", phone, "-6px"],
    ] as const) {
      const rule = declarationsFor({ selector, context });
      expect(rule).toContain(`inset-inline-start: ${offset};`);
      expect(rule).not.toMatch(/(?:^|\s)left:/);
    }
  });

  it("anchors the drawer at inline start and moves a closed RTL drawer out of view", () => {
    const closed = declarationsFor({ selector: ".cms-nav", context: drawer });
    expect(closed).toContain("inset-inline-start: 0;");
    expect(closed).toContain("transform: translateX(-100%);");
    expect(closed).toContain("visibility: hidden;");
    expect(closed).not.toMatch(/(?:^|\s)(?:left|right):/);
    expect(declarationsFor({ selector: ".cms-nav:dir(rtl):not(.is-open)", context: drawer }))
      .toContain("transform: translateX(100%);");
    const open = declarationsFor({ selector: ".cms-nav.is-open", context: drawer });
    expect(open).toContain("transform: translateX(0);");
    expect(open).toContain("visibility: visible;");
  });

  it("points a closed RTL section chevron toward its inline end", () => {
    expect(declarationsFor({ selector: ".cms-group-toggle.is-closed .cms-group-chevron" }))
      .toContain("transform: rotate(-90deg);");
    expect(declarationsFor({ selector: ".cms-group-toggle.is-closed:dir(rtl) .cms-group-chevron" }))
      .toContain("transform: rotate(90deg);");
  });
});

describe("page and editor action spacing follows reading order", () => {
  it("pushes page actions to inline end and releases that margin in a narrow pane", () => {
    const selector = ".page-toolbar > button:first-of-type";
    expect(declarationsFor({ selector })).toContain("margin-inline-start: auto;");
    expect(declarationsFor({ selector, context: narrow })).toContain("margin-inline-start: 0;");
    const status = declarationsFor({ selector: ".editor-action-row > select" });
    expect(status).toContain("margin-inline-end: auto;");
    expect(status).not.toContain("margin-right:");
    expect(declarationsFor({ selector: ".editor-action-row .btn-danger" })).toContain("margin-inline-start: var(--space-3);");
    expect(declarationsFor({ selector: ".editor-action-row .btn-danger", context: phone })).toContain("margin-inline-start: 0;");
    expect(declarationsFor({ selector: ".card-head-actions" })).toContain("margin-inline-start: auto;");
  });

  it("keeps the content editor's action overrides and slug reset on the same logical edge", () => {
    const slug = ".content-editor-header > .editor-slug";
    expect(declarationsFor({ source: editor, selector: slug })).toContain("margin-inline-start: auto;");
    expect(declarationsFor({ source: editor, selector: slug, context: narrow })).toContain("margin-inline-start: 0;");
    expect(declarationsFor({ source: editor, selector: ".content-action-row > .post-settings-trigger" }))
      .toContain("margin-inline-start: auto;");
    expect(declarationsFor({ source: editor, selector: ".editor-action-row .content-action-group .btn-danger" }))
      .toContain("margin-inline-start: 0;");
  });

  it("separates formatting groups at inline end and resets the open toolbar count at inline start", () => {
    const group = declarationsFor({ selector: ".editor-toolbar .grp" });
    expect(group).toContain("padding-inline-end: 8px;");
    expect(group).toContain("border-inline-end: 1px solid var(--border);");
    expect(group).not.toMatch(/(?:padding|margin|border)-(?:left|right):/);
    const last = declarationsFor({ selector: ".editor-toolbar .grp:last-child" });
    expect(last).toContain("border-inline-end: none;");
    expect(last).toContain("padding-inline-end: 0;");
    expect(declarationsFor({ selector: ".jini-post-toolbar__count" })).toContain("margin-inline-start: auto;");
    for (const selector of [".editor-toolbar .jini-post-toolbar__more", '.editor-toolbar .grp > [data-tb="primary"]:not([data-tb-rank="0"])']) {
      expect(declarationsFor({ selector, context: narrow })).toContain("margin-inline-start: auto;");
    }
    expect(declarationsFor({ selector: '.editor-toolbar[data-more-open="true"] .jini-post-toolbar__count', context: narrow }))
      .toContain("margin-inline-start: 0;");
  });
});

describe("preview controls share the action row's trailing edge", () => {
  it.each([
    { name: "post", source: editor, selector: ".post-preview-fab", collapsed: ".page > .editor-action-row + .post-preview-surface > .post-preview-fab" },
    { name: "page", source: pages, selector: ".page-preview-fab", collapsed: ".page-preview-host .page-preview-stage > .page-preview-fab" },
  ])("keeps $name preview controls at inline end in both expanded and collapsed views", ({ source, selector, collapsed }) => {
    const expandedRule = declarationsFor({ source, selector });
    expect(expandedRule).toContain("inset-inline-end: 0.6rem;");
    expect(expandedRule).not.toMatch(/(?:^|\s)right:/);
    const collapsedRule = declarationsFor({ source, selector: collapsed });
    expect(collapsedRule).toContain("inset-inline-end: 0;");
    expect(collapsedRule).not.toMatch(/(?:^|\s)right:/);
    // On phones the control returns to flow/sticky placement; the existing inset reset must
    // also clear the logical end so it does not acquire an unwanted horizontal sticky offset.
    expect(declarationsFor({ source, selector: collapsed, context: phone })).toContain("inset: auto;");
  });

  it("reserves the post preview slot after the gear at desktop and phone sizes", () => {
    const selector = ".page > .editor-action-row:has(+ .post-preview-surface) > .post-settings-trigger";
    expect(declarationsFor({ source: editor, selector })).toContain("margin-inline-end: 37px;");
    expect(declarationsFor({ source: editor, selector, context: phone })).toContain("margin-inline-end: 40px;");
  });

  it("reserves the page preview slot at inline end and opens its hint into the preview", () => {
    const slot = declarationsFor({ source: pages, selector: ".page > .editor-action-row:has(~ .page-preview-host)" });
    expect(slot).toContain("padding-inline-end: calc(40px + var(--space-2));");
    expect(slot).not.toContain("padding-right:");
    const hint = declarationsFor({ source: pages, selector: ".page-preview-fab-tip" });
    expect(hint).toContain("inset-inline-end: 0;");
    expect(hint).not.toMatch(/(?:^|\s)right:/);
  });
});

describe("notifications and inline help keep their clearance in RTL", () => {
  it("reserves toast dismissal space at the same inline end as its close button", () => {
    const body = declarationsFor({ selector: ".jini-toast-body" });
    expect(body).toContain("padding-inline-end: var(--space-4);");
    expect(body).not.toContain("padding-right:");
    const close = declarationsFor({ selector: ".jini-toast-close" });
    expect(close).toContain("inset-inline-end: 6px;");
    expect(close).not.toMatch(/(?:^|\s)(?:left|right):/);
    expect(declarationsFor({ selector: ".jini-toast:has(> .jini-toast-action)" })).toContain("padding-inline-end: var(--space-6);");
    expect(declarationsFor({ selector: ".jini-toast:has(> .jini-toast-action) .jini-toast-body" })).toContain("padding-inline-end: 0;");
    expect(declarationsFor({ selector: ".notice.error > .btn-secondary + .btn-secondary" })).toContain("margin-inline-start: var(--space-2);");
  });

  it("spaces help triggers after their text and preserves the local zero-margin overrides", () => {
    expect(declarationsFor({ selector: ".info-tip" })).toContain("margin-inline-start: 0.35rem;");
    expect(declarationsFor({ selector: ".site-admin-login-hint .info-tip" })).toContain("margin-inline-start: 0.25rem;");
    for (const selector of [".jini-agent-plugin-maturity .info-tip", ".jini-agent-plugin-linked-lock .info-tip"]) {
      expect(declarationsFor({ selector })).toContain("margin-inline-start: 0;");
    }
    for (const [source, selector] of [
      [media, ".media-card-title .info-tip"],
      [assistant, ".admin-chat-dock .jini-chat-pane__subagents .info-tip"],
    ] as const) {
      const rule = declarationsFor({ source, selector });
      expect(rule).toContain("margin-inline-start: 0;");
      expect(rule).not.toContain("margin-left:");
    }
    // This arrow uses a viewport X coordinate from the portaled tooltip, not a flow edge.
    expect(declarationsFor({ selector: ".info-tip-bubble::after" })).toContain("left: var(--info-tip-arrow-left, 50%);");
  });

  it("keeps leading tab icons and trailing counts and tags beside their label", () => {
    for (const selector of [".tab-bar-count", ".jini-tab-bar-tag"]) {
      expect(declarationsFor({ selector })).toContain("margin-inline-start: 0.4rem;");
    }
    for (const selector of [".jini-tab-bar-dot", ".tab-bar-icon"]) {
      expect(declarationsFor({ selector })).toContain("margin-inline-end: 0.4rem;");
    }
    expect(declarationsFor({ selector: ".jini-link-button" })).toContain("text-align: start;");
  });
});

describe("list-table cards keep their label gutter in RTL", () => {
  const meta = '> tbody > tr > td[data-label]:not(:first-child, :first-child:has(input[type="checkbox"]) + td, :last-child:has(button, a, select), :has(> input:not([type="checkbox"]), > select), [colspan])';

  it.each(["list-table", "jini-roles-list-table"])("aligns %s cells and phone action slots to the reading direction", (table) => {
    for (const cell of ["th", "td"]) {
      expect(declarationsFor({ selector: `.${table} ${cell}` })).toContain("text-align: start;");
    }
    expect(declarationsFor({ selector: `table.${table} > tbody > tr > td:last-child:not(:first-child):has(button, a, select)`, context: narrow }))
      .toContain("margin-inline-start: auto;");
    const label = declarationsFor({ selector: `table.${table} > tbody > tr > td[data-label]::before`, context: narrow });
    expect(label).toContain("margin-inline-end: 6px;");
    expect(label).not.toContain("margin-right:");
  });

  it.each(["list-table", "jini-roles-list-table"])("hangs %s metadata labels inside the leading padding, including wrapped values", (table) => {
    const cell = declarationsFor({ selector: `table.${table} ${meta}`, context: narrow });
    expect(cell).toContain("padding-inline-start: calc(var(--list-meta-label-w) + 12px);");
    expect(cell).not.toContain("padding-left:");
    const label = declarationsFor({ selector: `table.${table} ${meta}::before`, context: narrow });
    expect(label).toContain("float: inline-start;");
    expect(label).toContain("margin-inline-start: calc(-1 * (var(--list-meta-label-w) + 12px));");
    expect(label).toContain("margin-inline-end: 0;");
    expect(label).not.toMatch(/float: left;|(?:^|\s)margin:/);
  });

  it("resets the same logical gutter for Forms action, checkbox and number cells", () => {
    for (const cell of [
      'td[data-label]:nth-child(6):has(> .row-menu-trigger)',
      'td[data-label]:nth-child(4):has(> input[type="checkbox"])',
      'td[data-label]:nth-child(5):has(> input[type="number"], > span[aria-hidden])',
    ]) {
      const rule = declarationsFor({ source: forms, selector: `table.list-table.form-fields-table > tbody > tr > ${cell}`, context: narrow });
      expect(rule).toContain("padding-inline-start: 0;");
      expect(rule).not.toContain("padding-left:");
    }
  });
});
