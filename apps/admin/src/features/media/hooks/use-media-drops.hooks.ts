import { useEffect, useState, type DragEvent } from "react";
import type { MediaController } from "@jini-ai/admin/screens/media/hooks/use-media.hooks";

function isFileDrag({ dataTransfer }: DragEvent) {
  // Browsers hide the files themselves until drop.
  return dataTransfer?.types?.includes("Files") || dataTransfer?.files?.length > 0;
}

export function useMediaDrops(controller: MediaController, _optional = {}) {
  const [dragging, setDragging] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [index, setIndex] = useState(0);
  const [phase, setPhase] = useState<"ready" | "uploading" | "finished">("ready");
  const [errors, setErrors] = useState<string[]>([]);
  const file = files.at(index);

  function onDragOver(event: DragEvent) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDragging(true);
  }

  function onDrop(event: DragEvent) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    setDragging(false);
    const dropped = Array.from(event.dataTransfer.files ?? []);
    if (!dropped.length) return;
    if (!file) setErrors([]);
    controller.closeUpload();
    // A cancelled chooser's alt text describes its own file.
    controller.setAltDraft("");
    setFiles(pending => pending.concat(dropped));
  }

  // The dialog reads files[0] and guards against concurrent uploads. Wait for its
  // rendered result before starting the next file, which clears the previous error.
  useEffect(() => {
    if (!file || controller.uploading || phase === "uploading") return;
    if (phase === "finished") {
      const error = controller.uploadError;
      if (error) setErrors(previous => [...previous, `${file.name} — ${error}`]);
      if (index + 1 === files.length) {
        setFiles([]);
        setIndex(0);
      } else {
        setIndex(index + 1);
      }
      setPhase("ready");
      return;
    }
    const input = controller.fileInputRef.current;
    if (!input) return;
    const selection = new DataTransfer();
    selection.items.add(file);
    input.files = selection.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    setPhase("uploading");
    void controller.upload().then(() => setPhase("finished"));
  }, [controller, file, files.length, index, phase]);

  return {
    dragging, errors, file,
    openUpload(event: Parameters<MediaController["openUpload"]>[0]) {
      setErrors([]);
      controller.openUpload(event);
    },
    handlers: {
      onDragEnter: onDragOver, onDragOver, onDrop,
      onDragLeave(event: DragEvent) {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false);
      },
      onDragEnd: () => setDragging(false),
    },
  };
}
