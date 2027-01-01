import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { notifyRun } from "./run-notification.ts";

function fixture(focused = false) {
  const calls: string[] = [];
  const record = (name: string) => () => { calls.push(name); };
  const notification = Object.assign(new EventEmitter(), { show: record("notify") });
  const window = {
    isDestroyed: () => false, isMinimized: () => true, isFocused: () => focused,
    restore: record("restore"), show: record("show"), focus: record("window"),
  };
  const sender = { isDestroyed: () => false, focus: record("chat") };
  return { calls, notification, ports: { window, sender, supported: true, create: () => notification } };
}

test("click restores and focuses the originating window and chat once", async () => {
  const { calls, notification, ports } = fixture();
  const clicked = notifyRun(ports);
  notification.emit("click");
  notification.emit("close");
  assert.equal(await clicked, true);
  assert.deepEqual(calls, ["notify", "restore", "show", "window", "chat"]);
});

test("focused windows and unsupported systems are silent", async () => {
  for (const focused of [true, false]) {
    const { calls, ports } = fixture(focused);
    assert.equal(await notifyRun({ ...ports, supported: focused }), false);
    assert.deepEqual(calls, []);
  }
});

test("a closed chat cannot redirect a click to a different window", async () => {
  const { calls, notification, ports } = fixture();
  const clicked = notifyRun(ports);
  ports.sender.isDestroyed = () => true;
  notification.emit("click");
  assert.equal(await clicked, false);
  assert.deepEqual(calls, ["notify"]);
});
