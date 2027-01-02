/**
 * @file The on-disk store behind every site card's preview image: version token, read, atomic write,
 * delete and orphan sweep. The admin's Sites screen and the desktop app share it. Each caller keeps
 * its own folder, image type and file stem, because those decide where images already saved are found.
 *
 * The card record carries a VERSION (the file's mtime), never the bytes, because a listing is re-read
 * far more often than an image changes. Every failure is an answer, never a throw: a preview is
 * decoration, and failing to cache one must never take down what triggered it.
 */
import nodeFs from "node:fs";
import path from "node:path";
import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import { createNodeAtomicFilesystem, writeFileAtomic, type AtomicNativeFilesystem } from "@jini-ai/platform/fs";

/** The subset of `node:fs` the store touches — injectable so every failure branch is testable. */
export type PreviewFs = AtomicNativeFilesystem & Pick<typeof nodeFs, "readFileSync" | "mkdirSync" | "readdirSync">;

interface PreviewFiles {
  /** Absolute path of one preview. Says nothing about whether it exists. */
  path(required: { stem: string }): string;
  /** The capture's mtime in ms, or `null` when there is none: the ordinary state for a new site. */
  version(required: { stem: string }): number | null;
  read(required: { stem: string }): Buffer | null;
  /** @returns the new version token, or `null` when the write failed. */
  write(required: { stem: string; bytes: Buffer }): number | null;
  /** Best-effort; silent when there is none. */
  remove(required: { stem: string }): void;
  /** Delete every file in the folder that no listed stem claims, leftover temp files included. */
  sweep(required: { keep: readonly string[] }): void;
}

/**
 * A preview store over one folder and one file extension. `stem` must already be a safe path segment;
 * each caller validates or hashes its own.
 * @param optional.onWriteError receives the failure behind a `null` write.
 * @complexity Each call O(1) syscalls plus the image size; `sweep` is O(files + kept stems).
 */
export function createPreviewFiles(
  { directory, extension }: { directory: string; extension: string },
  { fs = nodeFs, onWriteError }: { fs?: PreviewFs; onWriteError?: (required: { error: unknown }) => void } = {},
): PreviewFiles {
  const fileFor = ({ stem }: { stem: string }): string => path.join(directory, `${stem}${extension}`);
  const removeQuietly = ({ file }: { file: string }): void => {
    // Invisible litter until then. Leave it; the next boot tries again.
    orFallbackSync({ work: () => fs.rmSync(file, { force: true }), fallback: undefined, step: "Remove preview cache file" });
  };
  return {
    path: fileFor,
    // No capture yet is the ordinary state for every new or never-started site.
    version: ({ stem }) => orFallbackSync({ work: () => fs.statSync(fileFor({ stem })).mtimeMs, fallback: null, step: "Read preview cache timestamp" }),
    read: ({ stem }) => orFallbackSync({ work: () => fs.readFileSync(fileFor({ stem })), fallback: null, step: "Read preview cache image" }),
    write({ stem, bytes }) {
      const file = fileFor({ stem });
      try {
        fs.mkdirSync(directory, { recursive: true });
        // A half-written image would carry a newer mtime than the good one it replaced, so a card
        // would swap a working thumbnail for a broken one. The package's writer types its content as
        // text, so the port writes the image bytes itself.
        writeFileAtomic({ filePath: file, content: "", fs: {
          ...createNodeAtomicFilesystem({}, { filesystem: fs }),
          write: ({ descriptor }) => { fs.writeFileSync(descriptor, bytes); },
        } }, { defaultMode: 0o666 & ~process.umask() });
        return fs.statSync(file).mtimeMs;
      } catch (error) {
        // The writer removed its temp file. The write already failed; a failed cleanup adds nothing to report.
        onWriteError?.({ error });
        return null;
      }
    },
    remove: ({ stem }) => removeQuietly({ file: fileFor({ stem }) }),
    sweep({ keep }) {
      const kept = new Set(keep.map((stem) => `${stem}${extension}`));
      // No folder yet is the ordinary first-run state, not a failure.
      const entries = orFallbackSync<string[]>({ work: () => fs.readdirSync(directory), fallback: [], step: "List preview cache files" });
      for (const entry of entries) if (!kept.has(entry)) removeQuietly({ file: path.join(directory, entry) });
    },
  };
}
