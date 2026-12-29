import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminExportRunSnapshot } from "@jini-ai/admin/core";
import type { AdminPublishRunSnapshot, AdminStaticPublishPreview } from "@jini-ai/admin/deployment/api/deployment-api.types";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { ApiError } from "@/lib/admin-http/request";
import { NETLIFY_TARGET } from "./publish-targets.fixture";

/** Exercise the retained host binding through its real API adapters. The controller suites use
 * fake ports and cannot catch a port or locale lost when composing this screen in Jini. */
const api = vi.hoisted(() => ({
  getSiteExportStatus: vi.fn(), triggerSiteExport: vi.fn(),
  getPublishTargets: vi.fn(), getPublishStatus: vi.fn(),
  getPublishPreview: vi.fn(), triggerPublish: vi.fn(),
}));

vi.mock("@/features/import-export/api/import-export-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/import-export/api/import-export-api")>();
  return { ...actual, importExportApi: {
    ...actual.importExportApi, getSiteExportStatus: api.getSiteExportStatus, triggerSiteExport: api.triggerSiteExport,
  } };
});

vi.mock("@/features/deployment/deployment-host-ports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/deployment/deployment-host-ports")>();
  return { ...actual, deploymentApi: {
    ...actual.deploymentApi, getPublishTargets: api.getPublishTargets, getPublishStatus: api.getPublishStatus,
    getPublishPreview: api.getPublishPreview, triggerPublish: api.triggerPublish,
  } };
});

vi.mock("@/hooks/use-admin-locale.hooks", () => ({ useAdminLocale: () => "es" }));

const { StaticSiteTab, STATIC_SITE_TAB_PROPS } = await import("../StaticSiteTab");
const EXPORT_RUN: AdminExportRunSnapshot = { status: "idle", startedAtIso: null, finishedAtIso: null, outputDir: null };
const PUBLISH_RUN: AdminPublishRunSnapshot = { status: "idle", startedAtIso: null, finishedAtIso: null, target: null };
const PREVIEW: AdminStaticPublishPreview = {
  target: NETLIFY_TARGET.id, valid: true, validationError: null, basePath: null,
  credentialsConfigured: true, credentialGuidance: null, willInjectNojekyll: false,
};

beforeEach(() => {
  api.getSiteExportStatus.mockResolvedValue(EXPORT_RUN);
  api.triggerSiteExport.mockResolvedValue(EXPORT_RUN);
  api.getPublishTargets.mockResolvedValue([NETLIFY_TARGET]);
  api.getPublishStatus.mockResolvedValue(PUBLISH_RUN);
  api.getPublishPreview.mockResolvedValue(PREVIEW);
  api.triggerPublish.mockResolvedValue(PUBLISH_RUN);
});
afterEach(cleanup);

describe("StaticSiteTab host controllers", () => {
  it("loads and triggers export through the host port, preserving clean options and locale", async () => {
    const { result } = renderHook(() => STATIC_SITE_TAB_PROPS.hooks.useStaticExportHook(), { wrapper: FetchQueryProvider });
    await waitFor(() => expect(result.current.run).toEqual(EXPORT_RUN));
    expect(api.getSiteExportStatus).toHaveBeenCalledWith();
    expect(result.current.t("Copied!")).toBe("¡Copiado!");

    act(() => result.current.setClean(true));
    await act(async () => { await result.current.trigger(); });

    expect(api.triggerSiteExport).toHaveBeenCalledTimes(1);
    expect(api.triggerSiteExport).toHaveBeenCalledWith({ clean: true });
    expect(result.current.triggerError).toBeNull();
  });

  it("loads targets, previews and publishes through the host port with the resolved locale", async () => {
    const { result } = renderHook(() => STATIC_SITE_TAB_PROPS.hooks.useStaticPublishHook(), { wrapper: FetchQueryProvider });
    await waitFor(() => expect(result.current.selectedTarget?.id).toBe(NETLIFY_TARGET.id));
    await waitFor(() => expect(result.current.run).toEqual(PUBLISH_RUN));
    expect(api.getPublishTargets).toHaveBeenCalledWith();
    expect(api.getPublishStatus).toHaveBeenCalledWith();
    expect(result.current.t("Copied!")).toBe("¡Copiado!");
    act(() => result.current.setProjectName("host-site"));

    await act(async () => { await result.current.checkPreview(); });
    const config = { target: NETLIFY_TARGET.id, fields: {} };
    expect(api.getPublishPreview).toHaveBeenCalledWith(config);
    expect(result.current.preview).toEqual(PREVIEW);

    await act(async () => { await result.current.publish({}); });
    expect(api.triggerPublish).toHaveBeenCalledTimes(1);
    expect(api.triggerPublish).toHaveBeenCalledWith({ config, projectName: "host-site" });
    expect(result.current.publishError).toBeNull();
  });
});

it("shows the consent review choices on a refused publish and clears them on retry", async () => {
  const warning = "Optional scripts may run without a visitor choice.";
  api.triggerPublish.mockRejectedValueOnce(new ApiError({ status: 409, message: "Review cookie consent before publishing." }, {
    code: "CONSENT_REVIEW_REQUIRED",
    body: { choices: [
      { id: "fix-now", label: "Fix now" },
      { id: "publish-without-banner", label: "Publish without banner", warning },
      { id: "unknown", label: "Unknown choice", href: "https://example.test" },
    ] },
  }));
  const { container } = render(<StaticSiteTab />, { wrapper: FetchQueryProvider });
  const publish = () => container.querySelector('[data-agent-element="deployment-static-site-publish-trigger"]') as HTMLButtonElement;
  const project = () => container.querySelector('[data-agent-element="deployment-static-site-publish-project-name"]') as HTMLInputElement;
  await waitFor(() => expect(project()).toBeInTheDocument());
  fireEvent.change(project(), { target: { value: "example-site" } });
  await waitFor(() => expect(publish()).toBeEnabled());
  fireEvent.click(publish());

  expect(await screen.findByRole("link", { name: "Fix now" })).toHaveAttribute("href", "/admin/consent?tab=overview");
  expect(screen.getByRole("link", { name: "Publish without banner" })).toHaveAttribute("href", "/admin/consent?tab=rules");
  expect(screen.getByText(warning)).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Unknown choice" })).toBeNull();

  fireEvent.click(publish());
  await waitFor(() => expect(screen.queryByRole("link", { name: "Fix now" })).toBeNull());
});

it("sends the current project name for a custom-domain preview and invalidates it when the name changes", async () => {
  api.getPublishPreview.mockClear();
  api.getPublishTargets.mockResolvedValue([{ ...NETLIFY_TARGET, configFields: [{ name: "customDomain", label: "Custom domain", required: false }] }]);
  const { result } = renderHook(() => STATIC_SITE_TAB_PROPS.hooks.useStaticPublishHook(), { wrapper: FetchQueryProvider });
  await waitFor(() => expect(result.current.selectedTarget?.id).toBe(NETLIFY_TARGET.id));
  act(() => result.current.setConfigField({ name: "customDomain", value: "www.example.com" }));
  expect(result.current.canPreview).toBe(false);
  act(() => result.current.setProjectName("fixture"));
  expect(result.current.canPreview).toBe(true);
  await act(async () => { await result.current.checkPreview(); });
  expect(api.getPublishPreview).toHaveBeenCalledWith({
    target: NETLIFY_TARGET.id, fields: { customDomain: "www.example.com", projectName: "fixture" },
  });
  expect(result.current.preview).toEqual(PREVIEW);
  act(() => result.current.setProjectName("another-fixture"));
  expect(result.current.preview).toBeUndefined();
});

it("uses the mounted publish form to show registrar instructions for the entered project", async () => {
  api.getPublishPreview.mockClear();
  api.getPublishTargets.mockResolvedValue([{ ...NETLIFY_TARGET, configFields: [{ name: "customDomain", label: "Custom domain", required: false }] }]);
  api.getPublishPreview.mockResolvedValue({
    ...PREVIEW, providerInspection: { domains: {
      inventoryStatus: "unknown",
      registrarInstructions: { delegation: { domain: "example.com", nameservers: ["ns1.dns.example"] }, records: [] },
    } },
  });
  const { container } = render(<StaticSiteTab />, { wrapper: FetchQueryProvider });
  const project = () => container.querySelector('[data-agent-element="deployment-static-site-publish-project-name"]') as HTMLInputElement;
  const preview = () => container.querySelector('[data-agent-element="deployment-static-site-publish-preview"]') as HTMLButtonElement;
  const domain = () => container.querySelector("#deployment-static-site-publish-custom-domain") as HTMLInputElement;
  await waitFor(() => expect(domain()).toBeInTheDocument());
  expect(project()).toBeInTheDocument();
  fireEvent.change(project(), { target: { value: "fixture" } });
  fireEvent.change(domain(), { target: { value: "www.example.com" } });
  expect(preview()).toBeEnabled();
  fireEvent.click(preview());

  expect(await screen.findByText("ns1.dns.example")).toBeInTheDocument();
  expect(api.getPublishPreview).toHaveBeenCalledWith({
    target: NETLIFY_TARGET.id, fields: { customDomain: "www.example.com", projectName: "fixture" },
  });
});
