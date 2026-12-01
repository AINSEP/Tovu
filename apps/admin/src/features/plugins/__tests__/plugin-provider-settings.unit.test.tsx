import userEvent from "@testing-library/user-event";
import { useWiredPluginProviderSettings } from "../hooks/use-plugin-provider-settings.hooks";
import { Button, Dialog } from "@jini-ai/ui-kit/react";
import { ProviderSettingField } from "@jini-ai/admin/screens/plugins/PluginProviderSettingField";
import { providerSettingRequiredHere } from "../rules";
import { useProviderSettingsFocus } from "@jini-ai/plugins/react/PluginProviderSettingsDialog";
import { act, fireEvent, render, screen, waitFor } from "@/__tests__/fetch-query-render";
import { describe, expect, it, vi } from "vitest";

import type { AdminPluginProviderSettings } from "@jini-ai/admin/screens/plugins/api/plugins-api.types";
import { PluginProviderSettingsDialog } from "@jini-ai/plugins/react/PluginProviderSettingsDialog";
import { PluginRow } from "@jini-ai/admin/screens/plugins/PluginRow";
import { createFakePluginsPort } from "../hooks/plugins-dependencies.hooks";
import { usePluginProviderSettings } from "@jini-ai/admin/screens/plugins/hooks/use-plugin-provider-settings.hooks";
import { describeApiError } from "../rules";
import { PluginRulesProvider } from "@jini-ai/admin/screens/plugins/rules-context";
import { pluginRules } from "../rules";
import { ApiError } from "@/lib/admin-http/request";

const requiredPluginProviderSettingsDialogHooks = {
  useProviderSettingsFocusHook: (required: Omit<Parameters<typeof useProviderSettingsFocus>[0], "document">) => useProviderSettingsFocus({ ...required, document }),
  kit: { Button, Dialog, ProviderSettingField }, providerSettingRequiredHere, legacyCredentialKey: "A key for this plugin was saved in an older format that Tovu no longer reads. Enter it again here and save.",
};

/**
 * @file The provider plugin settings card (2026-10-26) over the fake port: declared fields render,
 * secrets are password inputs that never show a value, a blank secret keeps the saved one, and load
 * and save failures surface as alerts. 2026-10-25 redesign: "<Name> settings" title, declared
 * defaults and options (select + "Custom…"), the show/hide eye, Save's pending state, and a
 * successful Save handing off to `onSaved` (the screen closes the card and toasts).
 */

const t = (key: string) => key;
const UNREADABLE_NOTICE = "Saved keys for this plugin can't be read on this machine. Enter them again here and save.";
const LEGACY_NOTICE = "A key for this plugin was saved in an older format that Tovu no longer reads. Enter it again here and save.";

function card(overrides: Partial<AdminPluginProviderSettings> = {}): AdminPluginProviderSettings {
  return { pluginId: "observability-opentelemetry", store: "project", keyId: "plugin-state:observability-opentelemetry:provider.config", usedByThisSite: false, usedBy: [], projectAvailable: true, appliesAt: "now", fields: [
    { name: "endpoint", label: "OTLP endpoint", hint: "https://…", secret: false, required: true, saved: true, value: "https://old.example.test" },
    { name: "headers", label: "OTLP headers", secret: true, required: false, saved: true },
  ], ...overrides };
}

function dialogWith(port: ReturnType<typeof createFakePluginsPort>, { onClose = () => {}, onSaved = () => {} }: { onClose?: () => void; onSaved?: () => void } = {}) {
  const useSettings = ({ pluginId }: { pluginId: string }) => usePluginProviderSettings({ pluginId, port, t, describeApiError });
  return render(<PluginProviderSettingsDialog {...requiredPluginProviderSettingsDialogHooks} plugin={{ id: "observability-opentelemetry", name: "OpenTelemetry" }} agentHandleBase="row-otel" onClose={onClose} onSaved={onSaved} useSettings={useSettings} />);
}

/** The control itself: the secret's eye button is also labelled "Show <label>". */
const control = (label: RegExp) => screen.getByLabelText(label, { selector: "input, select" }) as HTMLInputElement;
const findControl = (label: RegExp) => screen.findByLabelText(label, { selector: "input, select" }) as Promise<HTMLInputElement>;

function posthogCard(overrides: Partial<AdminPluginProviderSettings["fields"][number]> = {}): AdminPluginProviderSettings {
  return card({ pluginId: "analytics-posthog", fields: [
    { name: "host", label: "Region / host", secret: false, required: true, saved: false, default: "https://us.i.posthog.com", allowCustom: true,
      options: [{ value: "https://us.i.posthog.com", label: "US Cloud" }, { value: "https://eu.i.posthog.com", label: "EU Cloud" }], ...overrides },
    { name: "apiKey", label: "Project API key", secret: true, required: true, saved: false },
  ] });
}

function posthogDialog(providerSettings: Record<string, AdminPluginProviderSettings>, onSaved = () => {}) {
  const port = createFakePluginsPort({ providerSettings });
  const useSettings = ({ pluginId }: { pluginId: string }) => usePluginProviderSettings({ pluginId, port, t, describeApiError });
  render(<PluginProviderSettingsDialog {...requiredPluginProviderSettingsDialogHooks} plugin={{ id: "analytics-posthog", name: "PostHog" }} agentHandleBase="row-posthog" onClose={() => {}} onSaved={onSaved} useSettings={useSettings} />);
  return port;
}

describe("PluginProviderSettingsDialog", () => {
  it('keeps saved legacy headers private while they satisfy the token requirement through save', async () => {
    const onSaved = vi.fn();
    dialogWith(createFakePluginsPort({ providerSettings: { "observability-opentelemetry": card({ fields: [
      { name: "auth", label: "Authentication", secret: false, required: true, saved: true, value: "bearer", options: [{ value: "grafana-cloud", label: "Grafana Cloud" }, { value: "bearer", label: "Bearer" }] },
      { name: "token", label: "Token", secret: true, required: true, saved: false, requiredUnless: { field: "auth", equals: "none", orPresent: "headers" } },
      { name: "headers", label: "Headers", secret: true, required: false, saved: true },
    ] }) } }), { onSaved });
    expect((await findControl(/^Authentication/)).value).toBe('bearer');
    const token = control(/^Token/);
    expect(token.closest('.provider-settings-field')!.querySelector('.provider-settings-required')).toBeNull();
    expect(control(/^Headers/).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it('a kept saved header list waives a headerNames token requirement; the server decides on save (O1)', async () => {
    const onSaved = vi.fn();
    dialogWith(createFakePluginsPort({ providerSettings: { "observability-opentelemetry": card({ fields: [
      { name: "auth", label: "Authentication", secret: false, required: true, saved: true, value: "bearer", options: [{ value: "bearer", label: "Bearer" }, { value: "none", label: "None" }] },
      { name: "token", label: "Token", secret: true, required: true, saved: false, requiredUnless: { field: "auth", equals: "none", orPresent: "headers", headerNames: ["Authorization", "x-api-key"] } },
      { name: "headers", label: "Headers", secret: true, required: false, saved: true },
    ] }) } }), { onSaved });
    await findControl(/^Authentication/);
    const token = control(/^Token/);
    expect(token.closest('.provider-settings-field')!.querySelector('.provider-settings-required')).toBeNull();
    expect(token.hasAttribute('aria-required')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it('an entered header list without a declared auth header still requires Token', async () => {
    dialogWith(createFakePluginsPort({ providerSettings: { "observability-opentelemetry": card({ fields: [
      { name: "auth", label: "Authentication", secret: false, required: true, saved: true, value: "bearer", options: [{ value: "bearer", label: "Bearer" }, { value: "none", label: "None" }] },
      { name: "token", label: "Token", secret: true, required: true, saved: false, requiredUnless: { field: "auth", equals: "none", orPresent: "headers", headerNames: ["Authorization", "x-api-key"] } },
      { name: "headers", label: "Headers", secret: true, required: false, saved: true },
    ] }) } }));
    await findControl(/^Authentication/);
    fireEvent.change(control(/^Headers/), { target: { value: "X-Scope-OrgID=1" } });
    expect(control(/^Token/).getAttribute('aria-required')).toBe('true');
  });

  it('shows live required marks for Grafana instance ID and Token, including a kept saved token', async () => {
    dialogWith(createFakePluginsPort({ providerSettings: { "observability-opentelemetry": card({ fields: [
      { name: "auth", label: "Authentication", secret: false, required: true, saved: false, default: "grafana-cloud", options: [{ value: "grafana-cloud", label: "Grafana Cloud (instance ID + token)" }, { value: "bearer", label: "Token only (Bearer)" }, { value: "none", label: "No authentication (local collector, advanced)" }] },
      { name: "username", label: "Instance ID", secret: false, required: false, saved: false, requiredWhen: { field: "auth", in: ["grafana-cloud"] } },
      { name: "token", label: "Token", secret: true, required: true, saved: true, requiredUnless: { field: "auth", equals: "none" } },
    ] }) } }));
    const auth = await findControl(/^Authentication/);
    const instance = control(/^Instance ID/);
    const token = control(/^Token/);
    const hasMark = (input: HTMLInputElement) => input.closest('.provider-settings-field')!.querySelector('.provider-settings-required') !== null;
    expect(auth.value).toBe('grafana-cloud');
    expect(hasMark(instance)).toBe(true);
    expect(instance.getAttribute('aria-required')).toBe('true');
    expect(hasMark(token)).toBe(true);
    expect(token.hasAttribute('aria-required')).toBe(false);
    expect(token.value).toBe('');
    fireEvent.change(auth, { target: { value: 'bearer' } });
    expect(hasMark(instance)).toBe(false);
    expect(hasMark(token)).toBe(true);
    fireEvent.change(auth, { target: { value: 'none' } });
    expect(hasMark(instance)).toBe(false);
    expect(hasMark(token)).toBe(false);
    fireEvent.change(auth, { target: { value: 'grafana-cloud' } });
    expect(hasMark(instance)).toBe(true);
    expect(hasMark(token)).toBe(true);
  });

  it('requires Token by default and updates the requirement only for the explicit local collector choice', async () => {
    dialogWith(createFakePluginsPort({ providerSettings: { "observability-opentelemetry": card({ fields: [
      { name: "auth", label: "Authentication", secret: false, required: true, saved: false, default: "token", options: [{ value: "token", label: "Token" }, { value: "none", label: "No authentication (local collector, advanced)" }] },
      { name: "token", label: "Token", secret: true, required: true, saved: false, requiredUnless: { field: "auth", equals: "none" } },
    ] }) } }));
    const auth = await findControl(/^Authentication/);
    const token = control(/^Token/);
    expect(auth.value).toBe("token");
    expect(token.getAttribute("aria-required")).toBe("true");
    expect(token.value).toBe("");
    fireEvent.change(auth, { target: { value: "none" } });
    expect(token.hasAttribute("aria-required")).toBe(false);
    expect(screen.getByLabelText(/^Token/, { selector: "input" }).closest(".provider-settings-field")!.querySelector(".provider-settings-required")).toBeNull();
    fireEvent.change(auth, { target: { value: "token" } });
    expect(token.getAttribute("aria-required")).toBe("true");
  });

  it("renders the declared fields; a saved secret shows only that it is saved", async () => {
    dialogWith(createFakePluginsPort({ providerSettings: { "observability-opentelemetry": card() } }));
    const endpoint = await findControl(/OTLP endpoint/);
    expect(endpoint.value).toBe("https://old.example.test");
    const headers = control(/OTLP headers/);
    expect(headers.type).toBe("password");
    expect(headers.value).toBe("");
    expect(headers.placeholder).toBe("Saved — leave blank to keep");
    expect(screen.getByRole("heading", { name: "OpenTelemetry settings" })).toBeTruthy();
    expect(screen.getByText("Saved to your project — not used by any site yet")).toBeTruthy();
    expect(screen.queryByText("Takes effect the next time Tovu starts.")).toBeNull();
  });

  it("a key saved the retired way asks to be entered again; saving clears the notice", async () => {
    const providerSettings = { "observability-opentelemetry": card({ legacyCredential: true }) };
    dialogWith(createFakePluginsPort({ providerSettings }));
    const notice = await screen.findByText(LEGACY_NOTICE);
    expect(notice.getAttribute("role")).toBe("note");
    fireEvent.change(control(/OTLP endpoint/), { target: { value: "https://new.example.test" } });
    fireEvent.change(control(/OTLP headers/), { target: { value: "Authorization=Basic abc" } });
    fireEvent.submit(screen.getByRole("button", { name: "Save" }).closest("form")!);
    await waitFor(() => expect(screen.queryByText(LEGACY_NOTICE)).toBeNull());
  });

  it("saved keys this machine can't read ask to be entered again; saving clears the notice", async () => {
    const providerSettings = { "observability-opentelemetry": card({ unreadable: true, fields: card().fields.map((field) => ({ ...field, saved: false, value: undefined })) }) };
    dialogWith(createFakePluginsPort({ providerSettings }));
    const notice = await screen.findByText(UNREADABLE_NOTICE);
    expect(notice.getAttribute("role")).toBe("note");
    fireEvent.change(control(/OTLP endpoint/), { target: { value: "https://new.example.test" } });
    fireEvent.change(control(/OTLP headers/), { target: { value: "Authorization=Basic abc" } });
    fireEvent.submit(screen.getByRole("button", { name: "Save" }).closest("form")!);
    await waitFor(() => expect(screen.queryByText(UNREADABLE_NOTICE)).toBeNull());
  });

  it("normalizes non-secret camelCase field handles and keeps secret fields private", async () => {
    const posthog = card({ pluginId: "analytics-posthog", fields: [
      { name: "apiHost", label: "PostHog host", secret: false, required: true, saved: false },
      { name: "apiKey", label: "Project API key", secret: true, required: true, saved: false },
    ] });
    const port = createFakePluginsPort({ providerSettings: { "analytics-posthog": posthog } });
    const useSettings = ({ pluginId }: { pluginId: string }) => usePluginProviderSettings({ pluginId, port, t, describeApiError });
    render(<PluginProviderSettingsDialog {...requiredPluginProviderSettingsDialogHooks} plugin={{ id: "analytics-posthog", name: "PostHog" }} agentHandleBase="plugins-row-analytics-posthog" onClose={() => {}} onSaved={() => {}} useSettings={useSettings} />);
    const apiKey = await findControl(/Project API key/);
    expect(control(/PostHog host/).getAttribute("data-agent-element")).toBe("plugins-row-analytics-posthog-setting-api-host");
    // Secrets deliberately strip addressing, even when a manifest supplies a camelCase name.
    expect(apiKey.getAttributeNames().filter(name => name.startsWith("data-agent-"))).toEqual(["data-agent-private"]);
    expect(apiKey.getAttribute("data-agent-private")).toBe("");
  });

  it("no notice when nothing was saved the retired way", async () => {
    dialogWith(createFakePluginsPort({ providerSettings: { "observability-opentelemetry": card() } }));
    await findControl(/OTLP endpoint/);
    expect(screen.queryByText(LEGACY_NOTICE)).toBeNull();
    expect(screen.queryByText(UNREADABLE_NOTICE)).toBeNull();
  });

  it("saves edits; a blank secret keeps the saved one; the form resets secrets to blank", async () => {
    const providerSettings = { "observability-opentelemetry": card({ store: "site" }) };
    let saved = 0;
    dialogWith(createFakePluginsPort({ providerSettings }), { onSaved: () => { saved += 1; } });
    const endpoint = await findControl(/OTLP endpoint/);
    expect(screen.getByText("Saved for this site only")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saved).toBe(1));
    expect(providerSettings["observability-opentelemetry"].fields[1]!.saved).toBe(true);
    // A changed endpoint needs the saved secret entered again (it decides where the secret is sent).
    fireEvent.change(endpoint, { target: { value: "https://new.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Changing OTLP endpoint needs OTLP headers entered again.");
    expect(saved).toBe(1); // a refusal keeps the card open
    expect(providerSettings["observability-opentelemetry"].fields[0]!.value).toBe("https://old.example.test");
    fireEvent.change(control(/OTLP headers/), { target: { value: "Authorization=Basic abc" } });
    fireEvent.submit(screen.getByRole("button", { name: "Save" }).closest("form")!);
    await waitFor(() => expect(control(/OTLP headers/).value).toBe(""));
    expect(saved).toBe(2);
    expect(providerSettings["observability-opentelemetry"].fields[0]!.value).toBe("https://new.example.test");
  });

  it("a load failure and a save failure are shown as alerts; Cancel and Escape close", async () => {
    let closed = 0;
    const missing = dialogWith(createFakePluginsPort({}), { onClose: () => { closed += 1; } });
    expect((await screen.findByRole("alert")).textContent).toBe("No plugin with that id is installed.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent(document.querySelector("dialog")!, new Event("cancel", { cancelable: true })); // Escape
    expect(closed).toBe(2);
    missing.unmount();
    const port = createFakePluginsPort({ providerSettings: { "observability-opentelemetry": card() } });
    port.saveProviderSettings = async () => { throw new Error("down"); };
    dialogWith(port);
    await findControl(/OTLP endpoint/);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/down|failed to save plugin settings/);
  });

  it("Save is disabled and busy while the request is out, then hands off to onSaved", async () => {
    const port = createFakePluginsPort({ providerSettings: { "observability-opentelemetry": card() } });
    let release = () => {};
    const realSave = port.saveProviderSettings.bind(port);
    port.saveProviderSettings = ({ id, values }) => new Promise((resolve, reject) => { release = () => { realSave({ id, values }).then(resolve, reject); }; });
    let saved = 0;
    dialogWith(port, { onSaved: () => { saved += 1; } });
    await findControl(/OTLP endpoint/);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const busy = await screen.findByRole("button", { name: /Saving…/ }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy.querySelector(".provider-settings-spinner")).not.toBeNull();
    expect(saved).toBe(0);
    await act(async () => { release(); });
    await waitFor(() => expect(saved).toBe(1));
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("declared defaults, options and the secret eye", () => {
  it("a select with a declared default starts on it when nothing is saved; saving sends it", async () => {
    const providerSettings = { "analytics-posthog": posthogCard() };
    posthogDialog(providerSettings);
    const host = await findControl(/^Region \/ host/);
    expect(host.tagName).toBe("SELECT");
    expect(host.value).toBe("https://us.i.posthog.com");
    expect([...(host as unknown as HTMLSelectElement).options].map((option) => option.text)).toEqual(["US Cloud", "EU Cloud", "Custom…"]);
    fireEvent.change(control(/Project API key/), { target: { value: "phc_x" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(providerSettings["analytics-posthog"].fields[0]!.value).toBe("https://us.i.posthog.com"));
  });

  it("a saved value outside the options opens as Custom… with its text", async () => {
    posthogDialog({ "analytics-posthog": posthogCard({ saved: true, value: "https://ph.example.test" }) });
    const host = await findControl(/^Region \/ host/);
    expect(host.value).toBe("\u0000custom");
    expect((screen.getByLabelText("Custom Region / host") as HTMLInputElement).value).toBe("https://ph.example.test");
  });

  it("choosing Custom… shows a URL input; saving sends the typed URL", async () => {
    const providerSettings = { "analytics-posthog": posthogCard() };
    posthogDialog(providerSettings);
    const host = await findControl(/^Region \/ host/);
    expect(screen.queryByLabelText("Custom Region / host")).toBeNull();
    fireEvent.change(host, { target: { value: "\u0000custom" } });
    const custom = screen.getByLabelText("Custom Region / host") as HTMLInputElement;
    expect(custom.type).toBe("url");
    expect(custom.value).toBe("");
    fireEvent.change(custom, { target: { value: "https://ph.example.test" } });
    fireEvent.change(control(/Project API key/), { target: { value: "phc_x" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(providerSettings["analytics-posthog"].fields[0]!.value).toBe("https://ph.example.test"));
    // Back to a listed option hides the free text again.
    fireEvent.change(host, { target: { value: "https://eu.i.posthog.com" } });
    expect(screen.queryByLabelText("Custom Region / host")).toBeNull();
  });

  it("the eye shows and hides a secret, and re-masks once the field is cleared", async () => {
    posthogDialog({ "analytics-posthog": posthogCard() });
    const apiKey = await findControl(/Project API key/);
    const eye = screen.getByRole("button", { name: "Show Project API key" }) as HTMLButtonElement;
    expect(eye.type).toBe("button");
    expect(eye.getAttribute("aria-pressed")).toBeNull();
    expect(apiKey.type).toBe("password");
    fireEvent.change(apiKey, { target: { value: "phc_x" } });
    fireEvent.click(eye);
    expect(apiKey.type).toBe("text");
    expect(apiKey.getAttribute("spellcheck")).toBe("false");
    const hide = screen.getByRole("button", { name: "Hide Project API key" });
    expect(hide.getAttribute("aria-pressed")).toBeNull();
    fireEvent.change(apiKey, { target: { value: "" } });
    expect(apiKey.type).toBe("password");
    expect(screen.getByRole("button", { name: "Show Project API key" }).getAttribute("aria-pressed")).toBeNull();
  });
});

describe("fake port saves like the real route", () => {
  it("refuses undeclared names and unknown plugins", async () => {
    const port = createFakePluginsPort({ providerSettings: { p: card({ pluginId: "p" }) } });
    await expect(port.saveProviderSettings({ id: "p", values: { token: "x" } })).rejects.toMatchObject({ code: "PROVIDER_SETTINGS_INVALID" });
    await expect(port.getProviderSettings({ id: "nope" })).rejects.toMatchObject({ code: "PLUGIN_NOT_FOUND" });
    await expect(port.saveProviderSettings({ id: "p", values: { endpoint: " ", headers: "" } })).rejects.toMatchObject({ code: "PROVIDER_SETTINGS_SECRET_REENTRY" });
    await expect(port.saveProviderSettings({ id: "p", values: { endpoint: " ", headers: "a=b" } })).rejects.toMatchObject({ code: "PROVIDER_SETTINGS_REQUIRED" });
    const saved = await port.saveProviderSettings({ id: "p", values: { endpoint: "https://old.example.test", headers: "a=b" } });
    expect(saved.fields.map((field) => [field.saved, field.value])).toEqual([[true, "https://old.example.test"], [true, undefined]]);
  });

  it("keeps omitted fields and saved secrets while applying public defaults and trimming new values", async () => {
    const original = card({ pluginId: "p", fields: [
      { name: "host", label: "Host", secret: false, required: true, saved: false, default: "https://default.test" },
      { name: "token", label: "Token", secret: true, required: true, saved: true },
      { name: "note", label: "Note", secret: false, required: false, saved: false },
      { name: "optionalSecret", label: "Optional secret", secret: true, required: false, saved: false },
    ] });
    const port = createFakePluginsPort({ providerSettings: { p: original } });
    const saved = await port.saveProviderSettings({ id: "p", values: { host: " https://default.test ", token: " ", note: " ", optionalSecret: " " } });
    expect(saved.fields).toEqual([
      { name: "host", label: "Host", secret: false, required: true, saved: true, default: "https://default.test", value: "https://default.test" },
      { name: "token", label: "Token", secret: true, required: true, saved: true },
      { name: "note", label: "Note", secret: false, required: false, saved: false, value: "" },
      { name: "optionalSecret", label: "Optional secret", secret: true, required: false, saved: false },
    ]);
    expect(await port.getProviderSettings({ id: "p" })).toEqual(saved);
    expect(original.fields[0].value).toBeUndefined();
    const unchanged = await port.saveProviderSettings({ id: "p", values: {} });
    expect(unchanged.fields).toEqual(saved.fields);
  });

  it.each([
    { hint: undefined, message: "Token is required." },
    { hint: "Copy it from your provider.", message: "Token is required. Copy it from your provider." },
  ])("refuses an unsaved required secret with the declared hint: $hint", async ({ hint, message }) => {
    const original = card({ pluginId: "p", fields: [
      { name: "token", label: "Token", secret: true, required: true, saved: false, hint },
    ] });
    const expected = structuredClone(original);
    const port = createFakePluginsPort({ providerSettings: { p: original } });
    const refused = port.saveProviderSettings({ id: "p", values: { token: " " } });
    await expect(refused).rejects.toBeInstanceOf(ApiError);
    await expect(refused).rejects.toMatchObject({
      status: 400, code: "PROVIDER_SETTINGS_REQUIRED", message,
    });
    expect(await port.getProviderSettings({ id: "p" })).toEqual(expected);
    const saved = await port.saveProviderSettings({ id: "p", values: { token: " secret " } });
    expect(saved.fields).toEqual([{ name: "token", label: "Token", secret: true, required: true, saved: true, hint }]);
    expect(await port.getProviderSettings({ id: "p" })).toEqual(saved);
  });

  it("requires reentry only for saved secrets when the effective public value changes", async () => {
    const original = card({ pluginId: "p" });
    const expected = structuredClone(original);
    const port = createFakePluginsPort({ providerSettings: { p: original } });
    const refused = port.saveProviderSettings({ id: "p", values: { endpoint: "https://new.test" } });
    await expect(refused).rejects.toBeInstanceOf(ApiError);
    await expect(refused).rejects.toMatchObject({
      status: 400, code: "PROVIDER_SETTINGS_SECRET_REENTRY", message: "Changing OTLP endpoint needs OTLP headers entered again.",
    });
    expect(await port.getProviderSettings({ id: "p" })).toEqual(expected);
    const saved = await port.saveProviderSettings({ id: "p", values: { endpoint: "https://new.test", headers: " a=b " } });
    expect(saved.fields).toEqual([
      { ...expected.fields[0], value: "https://new.test", saved: true },
      { ...expected.fields[1], saved: true },
    ]);
    expect(await port.getProviderSettings({ id: "p" })).toEqual(saved);
  });

  it("refuses a write without a settings store even when a custom reader supplies a card", async () => {
    const port = createFakePluginsPort();
    const original = card();
    port.getProviderSettings = async () => original;
    const refused = port.saveProviderSettings({ id: original.pluginId, values: {} });
    await expect(refused).rejects.toBeInstanceOf(ApiError);
    await expect(refused).rejects.toMatchObject({
      status: 404, code: "PLUGIN_NOT_FOUND", message: "this plugin declares no provider settings",
    });
    expect(await port.getProviderSettings({ id: original.pluginId })).toEqual(original);
  });

  it("project key use is reversible and unknown keys fail without changing other cards", async () => {
    const original = card();
    const expected = structuredClone(original);
    const keyId = "plugin-state:observability-opentelemetry:provider.config";
    const port = createFakePluginsPort({ providerSettings: { p: original } });
    const refused = port.useProjectKey!({ keyId: "missing", use: true });
    await expect(refused).rejects.toBeInstanceOf(ApiError);
    await expect(refused).rejects.toMatchObject({
      status: 404, code: "KEY_NOT_FOUND", message: "project key not found",
    });
    expect(await port.getProviderSettings({ id: "p" })).toEqual(expected);
    await expect(port.useProjectKey!({ keyId, use: true })).resolves.toEqual({
      keyId, usedByThisSite: true, usedBy: ["this-site"], appliesAt: "now",
    });
    expect(await port.getProviderSettings({ id: "p" })).toEqual({ ...expected, usedByThisSite: true, usedBy: ["this-site"] });
    await expect(port.useProjectKey!({ keyId, use: false })).resolves.toEqual({
      keyId, usedByThisSite: false, usedBy: [], appliesAt: "now",
    });
    expect(await port.getProviderSettings({ id: "p" })).toEqual({ ...expected, usedByThisSite: false, usedBy: [] });
  });

  it("missing provider stores and missing cards report the same specific refusal", async () => {
    for (const port of [createFakePluginsPort(), createFakePluginsPort({ providerSettings: {} })]) {
      const missingCard = port.getProviderSettings({ id: "missing" });
      await expect(missingCard).rejects.toBeInstanceOf(ApiError);
      await expect(missingCard).rejects.toMatchObject({
        status: 404, code: "PLUGIN_NOT_FOUND", message: "this plugin declares no provider settings",
      });
      const missingKey = port.useProjectKey!({ keyId: "missing", use: false });
      await expect(missingKey).rejects.toBeInstanceOf(ApiError);
      await expect(missingKey).rejects.toMatchObject({
        status: 404, code: "KEY_NOT_FOUND", message: "project key not found",
      });
    }
  });
});

describe("PluginRow settings button", () => {
  it("is shown only when the row passes onSettings", () => {
    const plugin = { id: "x", name: "X", version: "1", source: "site" as const, tier: "tier-3" as const, status: "valid" as const, enabled: true, quarantine: null, errors: [], conflicts: [] };
    let opened = 0;
    const { rerender } = render(<PluginRulesProvider rules={pluginRules}><ul><PluginRow useAdminLocaleHook={() => "en"} plugin={plugin} t={t} expanded={false} onToggleExpanded={() => {}} agentHandleBase="row-x" action={null} onInspect={() => {}} /></ul></PluginRulesProvider>);
    expect(screen.queryByRole("button", { name: "Settings — X" })).toBeNull();
    rerender(<PluginRulesProvider rules={pluginRules}><ul><PluginRow useAdminLocaleHook={() => "en"} plugin={plugin} t={t} expanded={false} onToggleExpanded={() => {}} agentHandleBase="row-x" action={null} onInspect={() => {}} onSettings={() => { opened += 1; }} /></ul></PluginRulesProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Settings — X" }));
    expect(opened).toBe(1);
  });
});


it("uses a saved project key for this site through the shared port without another dialog", async () => {
  const providerSettings = { "observability-opentelemetry": card() };
  const onSaved = vi.fn();
  dialogWith(createFakePluginsPort({ providerSettings }), { onSaved });
  fireEvent.click(await screen.findByRole("button", { name: "Use the saved key for this site" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(providerSettings["observability-opentelemetry"].usedByThisSite).toBe(true);
  expect(screen.queryByRole("button", { name: "Use the saved key for this site" })).toBeNull();
  expect(screen.getByText("Used by this-site")).toBeTruthy();
});

it("labels an existing site key as site-only when a project store is available", async () => {
  dialogWith(createFakePluginsPort({ providerSettings: { "observability-opentelemetry": card({ store: "site", usedByThisSite: true }) } }));
  expect(await screen.findByText("Saved for this site only")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Use the saved key for this site" })).toBeNull();
});


it('keeps a committed startup failure visible with the shared safe reason and correction', async () => {
  const port = createFakePluginsPort({ providerSettings: { 'observability-opentelemetry': card() } });
  const message = 'Saved, but the provider could not start. Exporter unavailable. Correct the endpoint and save again.';
  port.saveProviderSettings = async () => card({ appliesAt: 'failed', message });
  const saved = vi.fn();
  dialogWith(port, { onSaved: saved });
  await findControl(/OTLP endpoint/);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect((await screen.findByRole('alert')).textContent).toBe(message);
  expect(saved).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
});

it("loads and saves the chosen provider card through the wired settings hook", async () => {
  const id = "observability-opentelemetry";
  const endpoint = `/api/admin/v1/workspaces/workspace-local/plugins/${id}/provider-settings`;
  const writes: unknown[] = [];
  let provider = card();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/settings/effective?namespace=core.language")) return Response.json({ data: [] });
    if (url !== endpoint) return Response.json({ error: "Unexpected provider" }, { status: 404 });
    if ((init?.method ?? "GET") === "GET") return Response.json(provider);
    if (init?.method !== "PUT") return Response.json({ error: "Unexpected method" }, { status: 405 });
    const body = JSON.parse(String(init.body));
    writes.push(body);
    provider = { ...provider, fields: provider.fields.map(field => field.name === "endpoint" ? { ...field, value: body.values.endpoint } : field) };
    return Response.json(provider);
  });
  try {
    const onSaved = vi.fn();
    render(<PluginProviderSettingsDialog {...requiredPluginProviderSettingsDialogHooks}
      plugin={{ id, name: "OpenTelemetry" }} agentHandleBase="row-otel" onClose={() => {}}
      onSaved={onSaved} useSettings={useWiredPluginProviderSettings} />);
    const endpointInput = await findControl(/^OTLP endpoint/);
    expect(endpointInput).toHaveValue("https://old.example.test");
    const user = userEvent.setup();
    await user.clear(endpointInput);
    await user.type(endpointInput, "https://new.example.test");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(writes).toEqual([{ values: { endpoint: "https://new.example.test", headers: "" } }]);
    expect(provider.fields.find(field => field.name === "endpoint")?.value).toBe("https://new.example.test");
  } finally {
    vi.unstubAllGlobals();
  }
});
