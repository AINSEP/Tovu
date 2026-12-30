import { expect, test, vi } from "vitest";
import { trackAdminAction } from "@/lib/browser-telemetry";
import { deploymentApi } from "@/features/deployment/deployment-host-ports";
import { importExportApi } from "@/features/import-export/api/import-export-api";
import { defaultStaticExportPort } from "../static-export-dependencies.hooks";
import { defaultStaticPublishPort } from "../static-publish-dependencies.hooks";

vi.mock("@/lib/browser-telemetry", () => ({ trackAdminAction: vi.fn() }));
vi.mock("@/features/deployment/deployment-host-ports", () => ({
  deploymentApi: { triggerPublish: vi.fn(), getPublishPreview: vi.fn() },
}));
vi.mock("@/features/import-export/api/import-export-api", () => ({
  importExportApi: { triggerSiteExport: vi.fn() },
}));

test("accepted export, publish, and preview actions track only fixed labels", async () => {
  const run = { status: "running" } as const;
  const preview = { valid: true };
  vi.mocked(importExportApi.triggerSiteExport).mockResolvedValue(run as never);
  vi.mocked(deploymentApi.triggerPublish).mockResolvedValue(run as never);
  vi.mocked(deploymentApi.getPublishPreview).mockResolvedValue(preview as never);
  const config = { target: "example-target", fields: { projectName: "sample-project" } };

  expect(await defaultStaticExportPort.triggerSiteExport({}, {})).toBe(run);
  expect(await defaultStaticPublishPort.triggerPublish({ config, projectName: "sample-project" })).toBe(run);
  expect(await defaultStaticPublishPort.getPublishPreview(config)).toBe(preview);
  expect(vi.mocked(trackAdminAction).mock.calls).toEqual([
    [{ action: "static_export_requested" }],
    [{ action: "static_publish_requested" }],
    [{ action: "publish_preview_requested" }],
  ]);

  vi.mocked(deploymentApi.triggerPublish).mockRejectedValue(new Error("refused"));
  await expect(defaultStaticPublishPort.triggerPublish({ config, projectName: "sample-project" })).rejects.toThrow("refused");
  expect(trackAdminAction).toHaveBeenCalledTimes(3);
});
