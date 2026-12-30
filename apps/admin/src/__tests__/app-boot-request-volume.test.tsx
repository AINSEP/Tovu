import { act, isInaccessible, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { finishRestoringConversation, renderSavedConversation } from "./app-boot-request-volume.fixture";
import { publishSettingsRefresh } from "@jini-ai/admin/shell/lib/settings-refresh-bus";
import { navigate } from "@jini-ai/admin/shell/lib/router";

const namespaces = ["core.language", "core.interface", "core.appearance", "core.execution"];
const resources = ["/auth/me", "/system/sites", "/system/assistant-full-cli", "/chart-providers", "/assistant/execution-credential"];

it("shares boot reads, retains per-pane health probes, and honors post-save settings notifications", async () => {
  const calls: URL[] = [];
  let locale = "en";
  renderSavedConversation({ calls, remoteMessages: [], readLocale: () => locale });
  await finishRestoringConversation();

  const count = (suffix: string) => calls.filter(url => url.pathname.endsWith(suffix)).length;
  for (const resource of resources) expect(count(resource), resource).toBe(1);
  // One inventory read plus one pane health probe. Restoring history keeps the pane mounted.
  expect(count("/api/agents")).toBe(2);
  const settingCount = (namespace: string) => calls.filter(url => url.pathname.endsWith("/settings/effective") && url.searchParams.get("namespace") === namespace).length;
  for (const namespace of namespaces) expect(settingCount(namespace), namespace).toBe(1);

  // Expire ordinary query freshness without firing the dock's independent health
  // poll: navigation must reuse boot/settings reads after a short-lived cache hit would expire.
  vi.setSystemTime(Date.now() + 11_000);

  // A route may change its screen, but must not restart boot, settings, or the restored chat pane.
  const main = document.getElementById("main-content");
  if (!main) throw new Error("The admin main content must stay mounted");
  const sidebar = document.getElementById("admin-sidebar");
  const dock = document.querySelector("aside.admin-chat-dock");
  if (!sidebar) throw new Error("The admin sidebar must stay mounted");
  expect(dock).not.toBeNull();
  for (const destination of ["/assistant?tab=admin", "/", "/assistant?tab=admin", "/"]) {
    act(() => navigate({ routePath: destination }));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(window.location.pathname).toBe(destination === "/" ? "/admin/" : "/admin/ai-assistant");
    expect(within(main).queryByRole("heading", { name: "Assistant route" }) !== null).toBe(destination !== "/");
    expect(document.querySelector("#main-content")).toBe(main);
    expect(document.querySelector("#admin-sidebar")).toBe(sidebar);
    expect(document.querySelector("aside.admin-chat-dock")).toBe(dock);
    expect(screen.getByText("Saved reply")).toBeInTheDocument();
    for (const resource of resources) expect(count(resource), resource).toBe(1);
    for (const namespace of namespaces) expect(settingCount(namespace), namespace).toBe(1);
    expect(count("/api/agents")).toBe(2);
  }

  locale = "fr";
  act(() => publishSettingsRefresh(["core.language"]));
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(document.documentElement.lang).toBe("fr");
  expect(settingCount("core.language")).toBe(2);
  expect([...sidebar.querySelectorAll("a[href]:not([role]), a[href][role=link]")].find(link => !isInaccessible(link))).toBeDefined();
  for (const namespace of namespaces.slice(1)) expect(settingCount(namespace), namespace).toBe(1);
  for (const resource of resources) expect(count(resource), resource).toBe(1);
  expect(count("/api/agents")).toBe(2);
});
