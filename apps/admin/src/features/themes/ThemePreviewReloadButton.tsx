import { ThemePreviewReloadControl } from "@jini-ai/admin/react";
import { useThemePreviewReloadButton } from "./hooks/use-theme-preview-refresh.hooks";

/** Bind the shared reload control to the injected preview-reload hook. */
export function WiredThemePreviewReloadButton({ disabled,
  useThemePreviewReloadButtonHook = useThemePreviewReloadButton }: { disabled?: boolean;
  useThemePreviewReloadButtonHook?: typeof useThemePreviewReloadButton; }) {
  const { label, reload, error } = useThemePreviewReloadButtonHook({}, {});
  return (
    <>
      <ThemePreviewReloadControl className="theme-explore-fullscreen-trigger" label={label} reload={reload} disabled={disabled} />
      {error ? <span role="alert">{error}</span> : null}
    </>
  );
}
