import { Media as MediaScreen, type MediaProps } from "@jini-ai/admin/screens/media/Media";
import type { useMediaDrops } from "./hooks/use-media-drops.hooks";

export type MediaPageProps = MediaProps & {
  hooks: MediaProps["hooks"] & { useMediaDropsHook: typeof useMediaDrops };
};

export function Media(props: MediaPageProps, _optional = {}) {
  const { hooks, kit } = props;
  const tabs = hooks.useMediaTabsHook(props.tabId);
  const { activeTab } = tabs;
  const providers = activeTab === "external-providers";
  const controller = hooks.useMediaHook({ tab: providers ? "all" : activeTab, itemId: props.itemId });
  const { t } = controller;
  const { dragging, errors, file, handlers, openUpload } = hooks.useMediaDropsHook(controller);

  return (
    <div className="media-drop-page" {...handlers}>
      {dragging && (
        <div className="media-drop-target">
          <div className="jini-file-dropzone__zone is-drag-over">
            <kit.UploadIcon />
            <span className="jini-file-dropzone__prompt">{t("Drop images or videos here")}</span>
          </div>
        </div>
      )}
      {file && <div className="notice media-drop-progress" role="status">{t("Uploading…")} {file.name}</div>}
      {errors.length > 0 && (
        <div className="notice error" role="alert">
          {errors.map((error, i) => <div key={i}>{error}</div>)}
        </div>
      )}
      {/* The Providers tab and initial loading state have no upload toolbar. */}
      {(providers || !controller.media) && <input hidden type="file" ref={controller.fileInputRef} />}
      <MediaScreen {...props} hooks={{ ...hooks, useMediaTabsHook: () => tabs, useMediaHook: () => ({ ...controller, openUpload }) }} />
    </div>
  );
}
