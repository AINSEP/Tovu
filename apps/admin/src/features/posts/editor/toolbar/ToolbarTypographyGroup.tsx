import { createFocusedEditorChain } from "../../PostEditor.hooks";
import { FONT_FAMILY_OPTIONS, FONT_SIZE_OPTIONS, LINE_HEIGHT_OPTIONS } from "@jini-ai/cms/react/posts/post-editor-input.rules";
import type { ToolbarGroupProps } from "./toolbar-group-props";

function TypographySelect({ label, name, value, options, onSelect }: {
  label: string;
  name: string;
  value: string;
  options: readonly { label: string; value: string }[];
  onSelect: (input: { value: string }) => void;
}) {
  return (
    <span className="tb-select-group">
      <span className="tb-select-label" aria-hidden="true">{label}</span>
      <select className="tb-select" title={name} aria-label={name} value={value}
        onChange={(e) => onSelect({ value: e.target.value })}>
        {options.map((opt) => (
          <option key={opt.label} value={opt.value}>{opt.label}</option>
        ))}
      </select>
    </span>
  );
}

/* Font family/size, line height (owner, 2026-08-11: "anything and everything"; made
    self-describing 2026-08-11 toolbar-polish pass) — closed preset `<select>`s (`rules.ts`'s
    `FONT_FAMILY_OPTIONS`/`FONT_SIZE_OPTIONS`/`LINE_HEIGHT_OPTIONS`), not free-text inputs:
    every value they can produce already passes `render.ts`'s own allowlist by construction.
    `""` (the leading option every list starts with — see `rules.ts`'s own comment for exactly
    how its LABEL was derived from a live measurement) unsets the attribute entirely rather
    than setting it to an empty string.

    Each select is now paired with a short visible `.tb-select-label` (owner: three controls
    that all read "Default" gave no clue which was font/size/line-height without hovering for
    the `title`). The label is `aria-hidden` — the select's own `aria-label` below already
    carries the accessible name, so a screen reader is not told the same thing twice. */
export function ToolbarTypographyGroup({ editor, state: s, t }: ToolbarGroupProps) {
  const chain = createFocusedEditorChain({ editor });
  return (
    <div className="grp">
      <TypographySelect label={t("Font")} name={t("Font family")} value={s.fontFamily} options={FONT_FAMILY_OPTIONS}
        onSelect={({ value }) => value ? chain().setFontFamily(value).run() : chain().unsetFontFamily().run()} />
      <TypographySelect label={t("Size")} name={t("Font size")} value={s.fontSize} options={FONT_SIZE_OPTIONS}
        onSelect={({ value }) => value ? chain().setFontSize(value).run() : chain().unsetFontSize().run()} />
      <TypographySelect label={t("Line")} name={t("Line height")} value={s.lineHeight} options={LINE_HEIGHT_OPTIONS}
        onSelect={({ value }) => value ? chain().setLineHeight(value).run() : chain().unsetLineHeight().run()} />
    </div>
  );
}
