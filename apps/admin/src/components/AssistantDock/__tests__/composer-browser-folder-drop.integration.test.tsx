import { fireEvent, screen, waitFor } from "@testing-library/react";
import { render } from "@/__tests__/chat-surfaces-render";
import { afterEach, expect, it, vi } from "vitest";
import { uploadLimitForFile } from "@tovu/contracts/upload-limits";
import { ChatPane } from "@jini-ai/chat/react";
import type { ChatTransport } from "@jini-ai/chat/core";
import { useRef, type DragEvent } from "react";
import { CHAT_ATTACHMENT_MAX_BATCH_BYTES, CHAT_ATTACHMENT_MAX_BYTES, useAttachmentUploader, useFolderDropBridge } from "../hooks/composer-files.hooks";

const transport: ChatTransport = {
  async startRun() { throw new Error("This test only stages attachments."); },
  async reattachRun() {},
  async fetchRunStatus() { return null; },
  async stopRun() {},
};
const translate = (key: string) => key;

function BrowserDock() {
  const composer = useRef(null);
  const dropCapture = useRef<(event: DragEvent<HTMLElement>) => void>(null);
  const uploader = useAttachmentUploader({ t: translate });
  useFolderDropBridge({ input: { composerHandle: composer }, onReady: handler => { dropCapture.current = handler; } });
  return (
    <aside onDropCapture={event => dropCapture.current?.(event)}>
      <ChatPane transport={transport} agents={[{ id: "codex", name: "Codex", available: true }]} uploadAttachments={uploader} />
    </aside>
  );
}

function directory(name: string, entries: readonly unknown[]) {
  return { name, isDirectory: true, createReader: () => {
    const batches = [entries, []];
    return { readEntries: (accept: (batch: readonly unknown[]) => void) => accept(batches.shift() ?? []) };
  } };
}

function entry(file: File) {
  return { name: file.name, fullPath: `/project/notes/${file.name}`, isFile: true, file: (accept: (file: File) => void) => accept(file) };
}

function dropFolder(files: readonly File[]) {
  const root = directory("project", [directory("notes", files.map(entry))]);
  render(<BrowserDock />);
  fireEvent.drop(screen.getByTestId("chat-pane-file-drop-target"), { dataTransfer: {
    types: ["Files"], files: [], items: [{ kind: "file", webkitGetAsEntry: () => root, getAsFile: () => null }],
  } });
}

afterEach(() => vi.unstubAllGlobals());

it("uploads the contents of a browser folder with their relative paths", async () => {
  const uploads: URL[] = [];
  const fetchAttachment = vi.fn(async (request: RequestInfo | URL) => {
    const url = new URL(String(request), "https://example.com");
    uploads.push(url);
    const index = uploads.length.toString().padStart(12, "0");
    return Response.json({ attachment: {
      path: `attachment:00000000-0000-4000-8000-${index}`, name: url.searchParams.get("name"), kind: "file", size: 3,
    } }, { status: 201 });
  });
  vi.stubGlobal("fetch", fetchAttachment);
  dropFolder([new File(["one"], "one.txt"), new File(["two"], "two.txt")]);
  await waitFor(() => expect(fetchAttachment).toHaveBeenCalledTimes(2));
  expect(uploads.map(url => url.pathname)).toEqual(["/api/attachments", "/api/attachments"]);
  expect(uploads.map(url => url.searchParams.get("relativePath")).sort()).toEqual([
    "project/notes/one.txt", "project/notes/two.txt",
  ]);
});

it("refuses an oversized file inside a browser folder before uploading", async () => {
  const upload = vi.fn();
  vi.stubGlobal("fetch", upload);
  const oversized = new File(["text"], "large.txt");
  Object.defineProperty(oversized, "size", { value: CHAT_ATTACHMENT_MAX_BYTES + 1 });
  dropFolder([oversized]);
  expect(await screen.findByText(/too large|50 MB/i)).toBeVisible();
  expect(upload).not.toHaveBeenCalled();
});

it("refuses a folder whose file count exceeds the attachment limit", async () => {
  const upload = vi.fn();
  vi.stubGlobal("fetch", upload);
  dropFolder(Array.from({ length: 11 }, (_, index) => new File(["text"], `file-${index}.txt`)));
  expect(await screen.findByText(/at most 10 files/i)).toBeVisible();
  expect(upload).not.toHaveBeenCalled();
});

it("refuses the whole browser folder when its total bytes exceed the message quota", async () => {
  const upload = vi.fn();
  vi.stubGlobal("fetch", upload);
  const perFile = Math.floor(CHAT_ATTACHMENT_MAX_BATCH_BYTES / 2) + 1;
  const files = ["one.mp4", "two.mp4"].map(name => {
    const file = new File(["video fixture"], name, { type: "video/mp4" });
    expect(perFile).toBeLessThan(uploadLimitForFile(file));
    Object.defineProperty(file, "size", { value: perFile });
    return file;
  });
  dropFolder(files);
  expect(await screen.findByText(/attachments for one message must total .* or less/i)).toBeVisible();
  expect(upload).not.toHaveBeenCalled();
});
