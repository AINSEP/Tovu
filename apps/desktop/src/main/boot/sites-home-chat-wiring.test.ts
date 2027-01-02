import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { DesktopChatMainDeps, startDesktopChat } from "../../desktop-chat-main.ts";

mock.module("electron", { namedExports: { app: { getPath: () => "/user-data" }, dialog: {}, ipcMain: {}, shell: {} } });
const { startSitesHomeChat } = await import("./sites-home-chat-wiring.ts");

test("embedded chat starts with the launch's saved-permissions reader", () => {
  const readFullCliAccess = async () => true;
  let started: DesktopChatMainDeps | undefined;
  const start = ((deps: DesktopChatMainDeps) => { started = deps; return Promise.resolve({}); }) as unknown as typeof startDesktopChat;
  startSitesHomeChat({ start, projectsPath: "/projects", readSender: () => undefined, shellUrl: "file:///shell", isQuitting: () => false,
    agentRuntime: {} as never, beforeAddedRows: () => {}, readSiteName: () => "Site", readFullCliAccess });
  assert.equal(started?.readFullCliAccess, readFullCliAccess);
  assert.equal(started?.userDataDir, "/user-data");
});
