import { renderHook } from "@/__tests__/render-with-jini-kits";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VIDEO_UPLOAD_LIMIT_BYTES, MAX_UPLOAD_BYTES } from "@tovu/contracts/upload-limits";
import { t as mediaT } from "@/features/media/media-i18n";
import { useAttachmentUploader } from "../AssistantDock/hooks/composer-files.hooks";

const SPANISH_50_MB = "Este archivo supera los 50 MB. Elige un archivo más pequeño o pide al asistente que lo convierta.";
const MB = 1024 * 1024;
// One stable translator, like the dock's memoized one: the uploader is memoized on it.
const t = (key: string) => mediaT({ locale: "es", key });

function sizedFile({ name, type, size }: { name: string; type: string; size: number }): File {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

afterEach(() => vi.unstubAllGlobals());

describe("composer upload size copy", () => {
  it("uses a fetch override installed after mount without rebuilding the uploader or resetting its batch quota", async () => {
    const attachment = { path: "attachment:notes", name: "notes.txt", kind: "file", size: 1 };
    const respond = async () => new Response(JSON.stringify({ attachment }), {
      status: 201, headers: { "content-type": "application/json" },
    });
    const mountFetch = vi.fn(respond);
    vi.stubGlobal("fetch", mountFetch);
    const { result, rerender } = renderHook(() => useAttachmentUploader({ t }));
    const upload = result.current;
    const file = new File(["a"], "notes.txt", { type: "text/plain" });
    const options = { batchId: "late-fetch", signal: new AbortController().signal };
    const requestFetch = vi.fn(respond);
    vi.stubGlobal("fetch", requestFetch);

    await expect(upload([file], options)).resolves.toEqual([attachment]);
    expect(mountFetch).not.toHaveBeenCalled();
    expect(requestFetch).toHaveBeenCalledWith(
      "/api/attachments?batch=late-fetch&name=notes.txt",
      expect.objectContaining({ method: "POST", body: file, signal: expect.any(AbortSignal) }),
    );

    rerender();
    expect(result.current).toBe(upload);
    await expect(result.current(Array.from({ length: 10 }, () => file), options))
      .rejects.toThrow("You can attach at most 10 files to one message.");
    expect(requestFetch).toHaveBeenCalledTimes(1);
  });

  it("composer oversize file shows the translated 50 MB copy and the video ceiling keeps its own copy", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { result } = renderHook(() => useAttachmentUploader({ t }));
    const options = { batchId: "b1", signal: new AbortController().signal };
    const image = sizedFile({ name: "photo.png", type: "image/png", size: MAX_UPLOAD_BYTES + 1 });
    await expect(result.current([image], options)).rejects.toThrow(SPANISH_50_MB);
    const hugeVideo = sizedFile({ name: "huge.mp4", type: "video/mp4", size: VIDEO_UPLOAD_LIMIT_BYTES + 1 });
    const refusal = await result.current([hugeVideo], options).catch((failure: unknown) => failure);
    expect(refusal).toBeInstanceOf(Error);
    expect((refusal as Error).message).toBe(`That file is 500.1 MB; the limit is ${VIDEO_UPLOAD_LIMIT_BYTES / MB} MB.`);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("the composer says the same ordinary copy in English and never sends the oversize bytes", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { result } = renderHook(() => useAttachmentUploader({ t: (key) => key }));
    const image = sizedFile({ name: "photo.png", type: "image/png", size: 60 * MB });
    await expect(result.current([image], { batchId: "b2", signal: new AbortController().signal })).rejects.toThrow("This file is larger than 50 MB. Choose a smaller file or ask the assistant to convert it.");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
