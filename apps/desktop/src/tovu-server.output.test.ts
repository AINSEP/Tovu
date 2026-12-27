import assert from "node:assert/strict";
import test from "node:test";
import { Writable } from "node:stream";
import { createBootOutputSink, describeServeReadinessFailure } from "./tovu-server.output.ts";
import { parseCliErrorLine } from "./tovu-server.ts";

test("readiness diagnostics distinguish a signal from an unknown exit and keep only the last five log lines", () => {
  const redactOutput = ({ text }: { text: string }) => text.replaceAll("private-key", "[redacted]");
  const describe = (failure: Parameters<typeof describeServeReadinessFailure>[0]["failure"]) =>
    describeServeReadinessFailure({ failure, redactOutput, parseCliErrorLine });
  assert.equal(describe({ type: "exit", code: null, signal: null, text: " \n" }),
    "tovu serve exited (code none) before reporting a port.");
  assert.equal(describe({ type: "exit", code: null, signal: "SIGTERM", text: "old\n2\n3\n4\n5\nprivate-key\n" }),
    "tovu serve exited (code SIGTERM) before reporting a port. Signal: SIGTERM.\n2\n3\n4\n5\n[redacted]");
});

test("readiness failures without a usable child name the cause and never echo the captured output", () => {
  const redactOutput = ({ text }: { text: string }) => text;
  const describe = (failure: Parameters<typeof describeServeReadinessFailure>[0]["failure"]) =>
    describeServeReadinessFailure({ failure, redactOutput, parseCliErrorLine });
  assert.equal(describe({ type: "missing-pid", text: "TOVU_READY port=4100\n" }),
    "tovu serve reported a boot line without a process id");
  assert.equal(describe({ type: "missing-stream", text: "partial boot log\n" }),
    "tovu serve is missing its stdout or stderr stream");
  assert.equal(describe({ type: "output-limit", text: "flood\n", maxOutputChars: 8 }),
    "tovu serve startup output exceeded the diagnostic limit.");
  assert.equal(describe({ type: "timeout", text: "waiting\n", readyTimeoutMs: 2500 }),
    "tovu serve did not report a port within 2500ms.\nwaiting");
});

test("a boot failure that printed Tovu's own error line reports that line instead of the raw tail", () => {
  const describe = (text: string) => describeServeReadinessFailure({
    failure: { type: "exit", code: 1, signal: null, text }, redactOutput: ({ text: raw }) => raw, parseCliErrorLine,
  });
  assert.equal(describe("booting\ntovu: PORT_IN_USE: port 4100 is taken\n"), "tovu serve failed: PORT_IN_USE: port 4100 is taken");
});

function collector(): { stream: Writable; text: () => string } {
  let text = "";
  return { stream: new Writable({ write(chunk, _encoding, done) { text += String(chunk); done(); } }), text: () => text };
}

test("the boot output sink redacts across chunks before mirroring to its own stream and caps each echoed line", async () => {
  const stdout = collector();
  const stderr = collector();
  const state = { outputTail: "", bootToken: null };
  const sink = createBootOutputSink({
    stream: "stderr", state, mirror: { stdout: stdout.stream, stderr: stderr.stream },
    redactOutput: ({ text }) => text.replaceAll("tok-a", "[redacted]"),
  });
  assert.ok(sink instanceof Writable, "the boot sink is a node Writable");
  sink.write("boot to");
  sink.write(`k-a ready\n${"x".repeat(2_500)}\n`);
  await new Promise<void>((resolve) => sink.end(resolve));
  const expected = `boot [redacted] ready\n${"x".repeat(1_994)} [cut]\n`;
  assert.equal(stderr.text(), expected);
  assert.equal(stdout.text(), "");
  assert.equal(state.outputTail, expected);
});

test("the boot output sink keeps only the latest 16 KiB of its redacted tail", async () => {
  const state = { outputTail: "", bootToken: null };
  const sink = createBootOutputSink({
    stream: "stdout", state, mirror: { stdout: collector().stream, stderr: collector().stream },
    redactOutput: ({ text }) => text,
  });
  assert.ok(sink instanceof Writable, "the boot sink is a node Writable");
  const line = `${"y".repeat(999)}\n`;
  for (let index = 0; index < 33; index += 1) sink.write(line);
  sink.write("last\n");
  await new Promise<void>((resolve) => sink.end(resolve));
  assert.equal(state.outputTail.length, 16_384 + "last\n".length);
  assert.ok(state.outputTail.endsWith(`${line}last\n`));
});
