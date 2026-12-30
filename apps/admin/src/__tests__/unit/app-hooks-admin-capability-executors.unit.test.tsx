import { PUBLISH_CONTENT_CAPABILITY } from "@tovu/publish-content-ui";
import { describe, expect, it, vi } from "vitest";

import { mountChatFolderPicker } from "../../features/fs-files/chat-folder-picker";
import { buildAdminCapabilityExecutors } from "../../lib/admin-capability-executors";
import { resetScreenshotCapturedBus, subscribeToScreenshotCaptured } from "@jini-ai/admin/shell/lib/agent-screenshot-bus";
import { ADMIN_CAPTURE_SCREENSHOT_CAPABILITY_ID } from "@jini-ai/admin/shell/lib/agent-screenshot";
import { type PublishRequestResult } from "@jini-ai/cms/publish/content/ui";

/**
 * @file `lib/admin-capability-executors.ts`'s `buildAdminCapabilityExecutors` — the `executors` map
 * `useAgentPageBridge` registers under `createFrontendSessionBridge`'s `"admin."` prefix (see that
 * hook's own doc comment, and `agent-screenshot.ts`'s module doc for the capability this answers).
 *
 * Extracted as a plain function specifically so this is testable with no `EventSource`, no
 * `createFrontendSessionBridge`, and no React render — the same "testability seam" pre-check every
 * other slice in this task followed.
 */

describe("buildAdminCapabilityExecutors", () => {
  it("registers exactly one prefix, 'admin.'", () => {
    const executors = buildAdminCapabilityExecutors({ contentEl: null }, { renderElementToCanvas: vi.fn() });
    expect(Object.keys(executors)).toEqual(["admin."]);
  });

  it("routes admin.capture_screenshot to captureAdminScreenshotToolResult, bound to the given element", async () => {
    const element = document.createElement("main");
    document.body.appendChild(element);
    const renderElementToCanvas = vi.fn().mockResolvedValue({
      toDataURL: () => `data:image/jpeg;base64,${"A".repeat(100)}`,
    });
    const executors = buildAdminCapabilityExecutors({ contentEl: element }, { renderElementToCanvas });

    const result = (await executors["admin."]!(ADMIN_CAPTURE_SCREENSHOT_CAPABILITY_ID, {})) as { content: unknown[] };

    expect(renderElementToCanvas).toHaveBeenCalledWith(element);
    expect(result.content).toHaveLength(2);
    expect(result.content[0]).toMatchObject({ type: "text" });
    expect(result.content[1]).toEqual({ type: "image", mimeType: "image/jpeg", data: "A".repeat(100) });
    document.body.removeChild(element);
  });

  it("rejects an unrecognized id under the 'admin.' prefix by name, rather than silently returning nothing", async () => {
    const executors = buildAdminCapabilityExecutors({ contentEl: null }, { renderElementToCanvas: vi.fn() });

    await expect(executors["admin."]!("admin.something_else", {})).rejects.toThrow(/admin\.something_else/);
  });

  it("announces a successful capture on the screenshot-captured bus", async () => {
    resetScreenshotCapturedBus();
    const listener = vi.fn();
    subscribeToScreenshotCaptured({ listener });
    const element = document.createElement("main");
    document.body.appendChild(element);
    const renderElementToCanvas = vi.fn().mockResolvedValue({
      toDataURL: () => `data:image/jpeg;base64,${"A".repeat(100)}`,
    });
    const executors = buildAdminCapabilityExecutors({ contentEl: element }, { renderElementToCanvas });

    await executors["admin."]!(ADMIN_CAPTURE_SCREENSHOT_CAPABILITY_ID, {});

    expect(listener).toHaveBeenCalledTimes(1);
    document.body.removeChild(element);
    resetScreenshotCapturedBus();
  });

  it("does NOT announce on the bus when capture fails (nothing was actually seen)", async () => {
    resetScreenshotCapturedBus();
    const listener = vi.fn();
    subscribeToScreenshotCaptured({ listener });
    // `element: null` -> captureAdminScreenshotToolResult's own "no admin content area" failure path.
    const executors = buildAdminCapabilityExecutors({ contentEl: null }, { renderElementToCanvas: vi.fn() });

    await executors["admin."]!(ADMIN_CAPTURE_SCREENSHOT_CAPABILITY_ID, {});

    expect(listener).not.toHaveBeenCalled();
    resetScreenshotCapturedBus();
  });

  // Plan §4 S3 — the chat/WebMCP relay's only door to the Publish dialog. `requestPublish` is
  // injected the same way `renderElementToCanvas` is above, so this needs no store/module mock.
  it("admin.publish_content opens the Publish dialog with the criteria and returns the plan summary", async () => {
    const planned: PublishRequestResult = {
      opened: true,
      planned: true,
      site: "tovu-com",
      willPublish: ["About"],
      willOverwrite: [],
      leftAlone: [],
      unmatchedItems: [],
      unknownTypes: [],
      nextStep: "Check the list in the Publish dialog, then click Publish.",
    };
    const requestPublish = vi.fn().mockResolvedValue(planned);
    const executors = buildAdminCapabilityExecutors({ contentEl: null }, { renderElementToCanvas: vi.fn(), requestPublishFn: requestPublish });

    const result = await executors["admin."]!(PUBLISH_CONTENT_CAPABILITY.id, { types: ["page"], overwrite: true });

    expect(requestPublish).toHaveBeenCalledWith({ types: ["page"], overwrite: true });
    expect(result).toEqual(planned);
  });

  it("admin.publish_content rejects a bad input", async () => {
    const requestPublish = vi.fn();
    const executors = buildAdminCapabilityExecutors({ contentEl: null }, { renderElementToCanvas: vi.fn(), requestPublishFn: requestPublish });

    await expect(executors["admin."]!(PUBLISH_CONTENT_CAPABILITY.id, { types: "page" })).rejects.toThrow(
      "admin.publish_content: 'types' must be an array of strings"
    );
    expect(requestPublish).not.toHaveBeenCalled();
  });

  it("answers still-working after 20 seconds when the first plan stays pending", async () => {
    vi.useFakeTimers();
    try {
      const requestPublish = vi.fn(() => new Promise<PublishRequestResult>(() => {}));
      const executors = buildAdminCapabilityExecutors({ contentEl: null }, { renderElementToCanvas: vi.fn(), requestPublishFn: requestPublish });
      const settled = vi.fn();
      const result = executors["admin."]!(PUBLISH_CONTENT_CAPABILITY.id, { types: ["page"] });
      void result.then(settled);
      await vi.advanceTimersByTimeAsync(19_999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toHaveBeenCalledTimes(1);
      await expect(result).resolves.toEqual({
        opened: true,
        planned: false,
        site: null,
        willPublish: [],
        willOverwrite: [],
        leftAlone: [],
        unmatchedItems: [],
        unknownTypes: [],
        nextStep: "Still working out what would change; the dialog will show it.",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the timeout when the first plan settles early", async () => {
    vi.useFakeTimers();
    try {
      const planned = { opened: true, planned: true };
      const executors = buildAdminCapabilityExecutors({ contentEl: null }, { renderElementToCanvas: vi.fn(), requestPublishFn: vi.fn().mockResolvedValue(planned) });
      await expect(executors["admin."]!(PUBLISH_CONTENT_CAPABILITY.id, {})).resolves.toEqual(planned);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("the folder chooser requires the attached admin chat instead of accepting a path from the model", async () => {
  const execute = buildAdminCapabilityExecutors({ contentEl: null })["admin."];
  if (!execute) throw new Error("Expected an admin capability executor.");
  await expect(execute("admin.choose_working_folder", { path: "workspace/example" })).rejects.toThrow(/takes no arguments/);
  await expect(execute("admin.choose_working_folder", {})).rejects.toThrow(/open an admin chat/i);
});


it("the chat folder chooser stages only what the person picks and reports cancellation and route refusals", async () => {
  const execute = buildAdminCapabilityExecutors({ contentEl: null })["admin."];
  if (!execute) throw new Error("Expected an admin capability executor.");
  const probe = vi.fn().mockResolvedValue({ available: true });
  const pick = vi.fn().mockResolvedValueOnce({ path: "selected-folder" }).mockResolvedValueOnce({ path: null });
  const onPicked = vi.fn();
  const close = mountChatFolderPicker({ deps: { probe, pick, isDialogAlreadyOpen: () => false }, onPicked });
  try {
    await expect(execute("admin.choose_working_folder", {})).resolves.toEqual({ status: "selected" });
    expect(probe).toHaveBeenCalledBefore(pick);
    expect(onPicked).toHaveBeenCalledExactlyOnceWith("selected-folder");
    await expect(execute("admin.choose_working_folder", {})).resolves.toEqual({ status: "cancelled" });
    probe.mockRejectedValueOnce(new Error("Sign in to the admin to choose a folder."));
    await expect(execute("admin.choose_working_folder", {})).rejects.toThrow("Sign in to the admin to choose a folder.");
    expect(pick).toHaveBeenCalledTimes(2);
    expect(onPicked).toHaveBeenCalledTimes(1);
  } finally {
    close();
  }
});

it("prepares a grantless API-key principal through the authenticated admin endpoint", async () => {
  const execute = buildAdminCapabilityExecutors({ contentEl: null })["admin."];
  if (!execute) throw new Error("Expected an admin capability executor.");
  const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ principal: {
    id: "ci-principal", displayName: "Build service", kind: "api_key", status: "active",
  } }, { status: 201 })).mockResolvedValueOnce(Response.json({ error: "Use an admin session", code: "FORBIDDEN" }, { status: 403 }));
  vi.stubGlobal("fetch", fetchMock);
  try {
    await expect(execute("admin.prepare_api_key_principal", { displayName: "Build service" })).resolves.toEqual({
      id: "ci-principal", displayName: "Build service", kind: "api_key", status: "active",
    });
    const [request, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(request)).toContain("/api/admin/v1/api-keys/principals");
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin" });
    expect(JSON.parse(String(init.body))).toEqual({ displayName: "Build service" });
    await expect(execute("admin.prepare_api_key_principal", { displayName: "Another build service" })).rejects.toThrow(/admin session/);
    await expect(execute("admin.prepare_api_key_principal", { displayName: "Build service", permissions: ["content.write"] })).rejects.toThrow(/permissions/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
