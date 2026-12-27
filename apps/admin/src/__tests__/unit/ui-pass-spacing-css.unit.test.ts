import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { effectiveDeclarationsFor } from "./css-declarations.test-helper";

/** @file Small layout faults: controls that touched, a two-line empty state torn apart by paragraph
 * margins, and a dialog heading outside the display font. */
const root = resolve(process.cwd(), "src");
const rule = (path: string, selector: string) => effectiveDeclarationsFor(readFileSync(resolve(root, path), "utf8"), selector);

describe("admin spacing and heading rules", () => {
  it("keeps the editor's Publish, Save and Delete 8px apart, wrapped or not", () => {
    expect(rule("styles/editor.css", ".content-action-group")).toContain("gap: var(--space-2);");
    expect(rule("styles/editor.css", ".content-action-row > .content-action-group")).toContain("row-gap: var(--space-2);");
  });

  it("separates a toolbar label from its select, and from the pair before it", () => {
    expect(rule("styles.css", ".tb-select-group")).toContain("gap: var(--space-2);");
    expect(rule("styles.css", ".tb-select-group + .tb-select-group")).toContain("margin-inline-start: var(--space-2);");
  });

  it("spaces a two-line empty state by its own gap, not paragraph margins", () => {
    expect(rule("styles.css", ".empty-state > p")).toContain("margin: 0;");
  });

  it("keeps a step heading's info icon clear of its label and focus ring", () => {
    const tip = rule("features/ai-assistant/ai-assistant.css", ".jini-visitor-step-head > .jini-ui-info-tip");
    expect(tip).toContain("margin-inline-start: 0;");
  });

  it("keeps the dock's failure line its own height, below the bar's buttons", () => {
    const notice = rule("styles/assistant.css", ".admin-chat-dock > .jini-chat-pane__notice");
    expect(notice).toContain("flex: 0 0 auto;");
    expect(notice).toContain("margin: 48px 12px 0;");
  });

  it("paints the floating failure card opaque, so the text under it never shows through", () => {
    expect(rule("styles.css", ".jini-admin-failure-notice > .notice.error"))
      .toContain("background: linear-gradient(var(--danger-bg), var(--danger-bg)) var(--bg);");
  });

  it("draws one box around a failed chat turn, not a filled wrapper around the notice", () => {
    const wrapper = rule("styles/assistant.css", ".admin-chat-dock .jini-agent-failure");
    expect(wrapper).toContain("padding: 0;");
    expect(wrapper).toContain("background: none;");
  });

  it("keeps Retry turn and Copy details quiet beside the 24px message icons", () => {
    for (const selector of [
      ".admin-chat-dock .jini-message-actions > button:not([class])",
      ".admin-chat-dock .jini-agent-failure details > button:not([class])",
    ]) {
      expect(rule("styles/assistant.css", selector)).toContain("min-height: 24px;");
      expect(rule("styles/assistant.css", selector)).toContain("background: transparent;");
    }
  });

  it("writes a neutral status pill in the darker text, which passes contrast on its grey fill", () => {
    expect(rule("styles.css", ".status-neutral")).toContain("color: var(--fg-2);");
  });

  it("pads the closed password recovery card evenly above and below its summary", () => {
    expect(rule("styles.css", "details.login-card:not([open])")).toContain("gap: 0;");
  });

  it("gives a connection form's password box the same width as its other fields", () => {
    expect(rule("styles.css", ".jini-source-config-field-row > .jini-secret")).toContain("flex: 1 1 auto;");
  });

  it("sets the form editor's unclassed notes as hints under a standard field label", () => {
    for (const selector of ['.field-group > label[for="form-provider"] ~ p', ".field-group > p.muted"]) {
      expect(rule("styles/forms.css", selector)).toContain("margin: 0;");
      expect(rule("styles/forms.css", selector)).toContain("color: var(--muted);");
    }
    expect(rule("styles.css", '.field-group > label[for="form-provider"]')).toContain("text-transform: uppercase;");
  });

  it("lets the memory card's controls wrap so the switch stays inside the card", () => {
    const controls = rule("styles.css", ".jini-ui-memory-panel-head-card > .jini-ui-memory-panel-head-controls");
    expect(controls).toContain("flex: 0 1 auto;");
    expect(controls).toContain("flex-wrap: wrap;");
  });

  it("loads the mail package's layout for its forms, before this app's own email rules", () => {
    const packaged = readFileSync(createRequire(import.meta.url).resolve("@jini-ai/user-management/react/mail/email.css"), "utf8");
    for (const selector of [".email-provider-form", ".email-field", ".email-list", ".email-provider"]) {
      expect(effectiveDeclarationsFor(packaged, selector)).toContain("flex-direction: column;");
    }
    const panel = readFileSync(resolve(root, "features/email/email-panel.tsx"), "utf8");
    const packagedAt = panel.indexOf('import "@jini-ai/user-management/react/mail/email.css";');
    expect(packagedAt).toBeGreaterThan(-1);
    expect(panel.indexOf('import "../../styles/email.css";')).toBeGreaterThan(packagedAt);
  });

  it("draws no outer frame around an Email tab's section, under the wrapper class the view renders", () => {
    const card = rule("styles/email.css", ".email-sections .jini-settings-section-card.jini-admin-email-card");
    expect(card).toContain("border: 0;");
    expect(card).toContain("padding: 0;");
    const view = readFileSync(createRequire(import.meta.url).resolve("@jini-ai/user-management/react/mail/Email"), "utf8");
    expect(view).toMatch(/className: "[^"]*\bemail-sections\b/);
  });

  it("keeps the observability buttons at their own width", () => {
    const button = rule("styles.css", ".jini-observability-section .jini-settings-section > .jini-button");
    expect(button).toContain("align-self: flex-start;");
  });

  it("breaks a long script path inside the consent cards", () => {
    const code = rule("integrations/jini-admin/consent-screen.css", ".jini-consent-page .jini-card code");
    expect(code).toContain("overflow-wrap: anywhere;");
  });

  it("stretches the password field of a measured form like its other fields", () => {
    const wrapper = rule("styles.css", ".form-measure.integrations-form > div:has(> .jini-secret)");
    expect(wrapper).toContain("align-self: stretch;");
    expect(wrapper).toContain("flex-direction: column;");
  });

  it("draws the media picker's Cancel as a secondary button", () => {
    const cancel = rule("integrations/jini-admin/jini-media.css", ".jini-media-picker-dialog .jini-media-picker-footer > button:not(.jini-media-picker-back)");
    expect(cancel).toContain("background: var(--jini-control-bg);");
    expect(cancel).toContain("color: var(--fg-2);");
  });

  it("lets a media card's date wrap so the file size stays readable", () => {
    expect(rule("styles/media.css", ".media-card-size")).toContain("flex-wrap: wrap;");
  });

  it("leaves link-styled buttons in list tables unboxed", () => {
    const selector = 'td button:not([class*="btn-"]):not(.link-button, .jini-link-button)';
    expect(rule("styles.css", `.list-table ${selector}`)).toContain("border: 1px solid var(--border-strong);");
    const css = readFileSync(resolve(root, "styles.css"), "utf8");
    // Excluding only one of the two class names lets this rule box the other.
    expect(css).not.toContain('.list-table td button:not([class*="btn-"]):not(.jini-link-button)');
  });

  it("does not re-apply only the select arrow in dark mode", () => {
    // On a select whose own `background` shorthand reset the repeat, that tiles the arrow across it.
    expect(readFileSync(resolve(root, "styles.css"), "utf8")).not.toContain(':root[data-theme="dark"] select:not(');
  });

  it("sets the media edit dialog's heading in the display font", () => {
    expect(rule("styles/media.css", ".media-edit-dialog h2")).toContain("font-family: var(--font-display);");
  });

  it("writes the credential Warning word in the theme's own warning colour", () => {
    // A lightness fixed for white paper was 1.9:1 on the dark theme's background.
    expect(rule("styles/site-transfer.css", ".site-transfer-notice-word")).toContain("color: var(--warning);");
  });
});
