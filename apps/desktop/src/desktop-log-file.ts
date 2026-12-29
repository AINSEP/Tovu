/**
 * @file The desktop main process's own durable log, `<userData>/logs/main.log` (rotated, owner-only,
 * redacted). A packaged app has no terminal, so console lines, window errors and site/daemon child
 * output were otherwise lost. Writing never throws: Jini's sink disables itself on a disk failure.
 */
import { Writable } from "node:stream";
import { installConsoleTee } from "@jini-ai/observability/console-tee";
import { createRotatingLogFileSink } from "@jini-ai/observability/log-file";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";

type Level = "debug" | "info" | "warn" | "error";
type Streams = { stdout: Pick<Writable, "write">; stderr: Pick<Writable, "write"> };
/** The two Electron events this reads; `app` and a window's `webContents` satisfy it. */
type Events = Pick<NodeJS.EventEmitter, "on">;
type ConsoleMessage = { level: string; message: string; sourceId: string; lineNumber: number };

const MAX_MESSAGE_CHARS = 4_000;
const redact = ({ text }: { text: string }): string => redactSecretShapes({ text }).text;

export interface DesktopLogFile {
  /** Child-output streams that keep writing to `streams` and also file each line. */
  mirror(required: { source: "site" | "daemon"; streams?: Streams }): { stdout: Writable; stderr: Writable };
  /** Files the console errors of every window and site tab, which only DevTools would show. */
  watchWindows(required: { app: Events }): void;
}

function createAppend(filePath: string) {
  const sink = createRotatingLogFileSink({ filePath });
  let seq = 0;
  return ({ level, source, message }: { level: Level; source: string; message: string }): void => {
    sink.write({ entry: { seq: ++seq, at: new Date().toISOString(), level, source, message: message.slice(0, MAX_MESSAGE_CHARS) } });
  };
}

// Children write one already-redacted line per call; redacting again is cheap and keeps the file safe.
function fileAndForward({ stream, file }: { stream: Pick<Writable, "write">; file: (message: string) => void }): Writable {
  return new Writable({
    write(chunk, _encoding, done) {
      stream.write(chunk);
      file(redact({ text: String(chunk).trimEnd() }));
      done();
    },
  });
}

// The query can carry one-use sign-in values, so only the address and line are kept.
function describeWindowError({ message, sourceId, lineNumber }: ConsoleMessage): string {
  return `[tovu-desktop] window error (${sourceId.split(/[?#]/, 1)[0]}:${lineNumber}): ${message}`;
}

export function installDesktopLogFile({ filePath }: { filePath: string }, { target = console }: { target?: Console } = {}): DesktopLogFile {
  const append = createAppend(filePath);
  installConsoleTee({ buffer: { append } }, { target, source: "desktop", redact });
  return {
    mirror: ({ source, streams = process }) => ({
      stdout: fileAndForward({ stream: streams.stdout, file: message => append({ level: "info", source, message }) }),
      stderr: fileAndForward({ stream: streams.stderr, file: message => append({ level: "warn", source, message }) }),
    }),
    watchWindows: ({ app }) => {
      app.on("web-contents-created", (_event: unknown, contents: Events) => {
        contents.on("console-message", (details: ConsoleMessage) => {
          if (details.level === "error") target.error(describeWindowError(details));
        });
      });
    },
  };
}
