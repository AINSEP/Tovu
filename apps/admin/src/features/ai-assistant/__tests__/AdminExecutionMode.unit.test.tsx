import { useExecutionCredential } from "@jini-ai/ui";
import { useWiredAdminExecutionCredential } from "@/hooks/use-admin-execution-credential.hooks";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { useTovuSettingsExecution } from "@/hooks/use-tovu-execution-adapters.hooks";
import { render, screen, within } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ByokConfig, ExecutionConfig } from "@jini-ai/core/contracts/execution";

import { AdminExecutionMode as RealAdminExecutionMode } from "../AiAssistant";
import type { ComponentProps } from "react";
import { useTovuExecutionPolicy } from "@/hooks/use-tovu-execution-policy.hooks";

// These existing scenarios exercise a local host; runtime IO remains behind the policy seam.
function AdminExecutionMode(props: Omit<ComponentProps<typeof RealAdminExecutionMode>, "useExecutionPolicy">) {
  return <RealAdminExecutionMode useExecutionPolicy={(input) => useTovuExecutionPolicy(input, { desktop: true })} {...props} />;
}
import type { AdminExecutionModeController } from "../hooks/use-admin-execution-mode.hooks";
import { createFakeAdminExecutionCredentialPort } from "@jini-ai/admin/shell/hooks/admin-execution-credential-port.hooks";
import {
  useAdminExecutionCredential,
  type AdminExecutionCredentialController,
} from "@/hooks/use-admin-execution-credential.hooks";
import type { SettingsSlice } from "@jini-ai/ui/panel-kit";
import type { AdminExecutionCredential } from "@jini-ai/core/contracts/site/api-ai-assistant-api-types";
import { createExecutionPort, DEFAULT_EXECUTION_CONFIG } from "@/lib/execution-settings";
import {
  GOOGLE,
  GOOGLE_ADMIN_KEY,
  OPENAI,
  apiKeyField,
  createServerPinnedProbes,
  formOn,
  presetFor,
  settle,
} from "@/lib/__tests__/stored-credential-endpoint.test-helpers";

const requiredAdminExecutionModeHooks = {
  useAdminExecutionCredentialHook: useWiredAdminExecutionCredential,
  useAdminLocaleHook: useAdminLocale,
  useTovuSettingsExecutionHook: useTovuSettingsExecution,
};

/**
 * @file First direct test for `AdminExecutionMode` (previously unexported, no test file of its own —
 * only reachable through `AiAssistant`'s "Admin AI Assistant" tab). Exported alongside this file in
 * the same Orc-BASH pass that converted its inline `useWiredAdminExecutionCredential({...})` call
 * (`AiAssistant.tsx`) into the `useAdminExecutionCredentialHook` prop below — the seam this suite
 * exercises. Mirrors `SettingsUi.unit.test.tsx`'s identical "renders from the injected fake, not a
 * real round trip" assertion for the SAME shared hook's other mount, since the two must never
 * disagree (see `AdminExecutionMode`'s own doc comment in `AiAssistant.tsx`).
 */

function makeSlice<T>(value: T, overrides: Partial<SettingsSlice<T>> = {}): SettingsSlice<T> {
  return {
    value,
    loadError: null,
    saveState: { status: "idle" },
    onChange: vi.fn(),
    refresh: vi.fn(),
    ...overrides,
  };
}

function fakeExecutionModeController(overrides: Partial<AdminExecutionModeController> = {}): AdminExecutionModeController {
  return {
    port: { current: createExecutionPort() },
    execution: makeSlice<ExecutionConfig>(DEFAULT_EXECUTION_CONFIG),
    ...overrides,
  };
}

/** Same fake shape as `SettingsUi.unit.test.tsx`'s `fakeAdminExecutionCredentialController` — the two
 *  mounts share one `AdminExecutionCredentialController` type, so one fake helper shape fits both. */
function fakeAdminExecutionCredentialController(
  overrides: Partial<AdminExecutionCredentialController> = {},
): AdminExecutionCredentialController {
  return {
    stored: null,
    apiKeyStoredExternally: false,
    apiKeyPlaceholder: undefined,
    storedKeyIsForOtherEndpoint: false,
    canDiscoverModels: true,
    saveState: { status: "idle" },
    settingsSaveState: { status: "idle" },
    canSaveKey: false,
    saveKey: vi.fn(async () => {}),
    saveSettings: vi.fn(async () => {}),
    legacyKey: null,
    migrateLegacyKey: vi.fn(async () => {}),
    dismissLegacyPrompt: vi.fn(),
    ...overrides,
  };
}

describe("D-21 execution detection scope", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([true, false])("uses the existing desktop bridge for scope copy (desktop=%s)", (desktop) => {
    vi.stubGlobal("tovuFiles", desktop ? { getPathForFile: () => "" } : undefined);
    vi.stubGlobal("tovuVoice", undefined);
    render(
      <AdminExecutionMode {...requiredAdminExecutionModeHooks}
        useAdminExecutionModeHook={() => fakeExecutionModeController({
          port: { current: {
            detectLocalAgents: async () => [],
            testConnection: async () => ({ ok: true }),
          } },
        })}
        useAdminExecutionCredentialHook={() => fakeAdminExecutionCredentialController()}
      />,
    );
    const expected = desktop ? "Detected on this computer." : "Detected on the Tovu server, not on your own computer.";
    const other = desktop ? "Detected on the Tovu server, not on your own computer." : "Detected on this computer.";
    // Jini 0.7.53 gives the mode tab a fixed caption and keeps the host's scope beside the detected CLIs.
    const modeTab = screen.getByRole("tab", { name: /^Local CLI/ });
    expect(within(modeTab).getByText("Use a code-agent CLI")).toBeInTheDocument();
    expect(document.querySelector(".jini-local-cli-scope")).toHaveTextContent(expected);
    expect(screen.getByText(expected)).toHaveClass("jini-local-cli-scope");
    expect(screen.queryByText(other)).not.toBeInTheDocument();
  });
});

describe("AdminExecutionMode — useAdminExecutionCredentialHook injection", () => {
  it("renders the migration prompt from the injected fake, not from a real credential round trip", () => {
    render(
      <AdminExecutionMode {...requiredAdminExecutionModeHooks}
        useAdminExecutionModeHook={() => fakeExecutionModeController()}
        useAdminExecutionCredentialHook={() =>
          fakeAdminExecutionCredentialController({ legacyKey: "sk-legacy-from-fake" })
        }
      />,
    );
    // `AdminByokMigrationPrompt` renders only when `controller.legacyKey` is non-null — the real
    // hook can't settle a network GET synchronously within `render()`, so this text appearing at
    // all proves the fake controller is what fed this panel, not the real wired hook.
    expect(screen.getByText(/We found a saved key in this browser/)).toBeInTheDocument();
  });

  it("mounts BOTH save footers into the REAL ExecutionTab slots when BYOK mode is selected", () => {
    // The real composition, not a replica: `AdminByokKeyFooter` and `AdminByokSettingsFooter` are
    // handed to `@jini-ai/ui`'s `ExecutionTab` as `apiKeyFooter`/`formFooter`, and `ExecutionTab`
    // forwards them to `ByokProviderForm`'s two slots. A unit test of either footer alone would pass
    // with the prop never wired through — this is what proves the pass-through exists at both hops.
    //
    // `mode: "byok"` because the default is `local-cli`, which renders the CLI grid and no card.
    render(
      <AdminExecutionMode {...requiredAdminExecutionModeHooks}
        useAdminExecutionModeHook={() =>
          fakeExecutionModeController({ execution: makeSlice<ExecutionConfig>({ ...DEFAULT_EXECUTION_CONFIG, mode: "byok" }) })
        }
        useAdminExecutionCredentialHook={() => fakeAdminExecutionCredentialController()}
      />,
    );

    expect(screen.getByRole("button", { name: "Save key" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save settings" })).toBeInTheDocument();
  });

  it("still renders normally when the credential hook is left at its default", () => {
    render(<AdminExecutionMode {...requiredAdminExecutionModeHooks} useAdminExecutionModeHook={() => fakeExecutionModeController()} />);
    // No migration prompt (nothing to fake a legacy key with), but the execution form itself renders.
    expect(screen.queryByText(/We found a saved key in this browser/)).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^Local CLI/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /^API key/ })).toHaveAttribute("aria-selected", "false");
  });

  it("renders exactly one save-confirmation line when a BYOK settings save completes", () => {
    // Owner-reported bug: the ledger's own generic auto-save line (`execution.saveState`, fed by every
    // edit to `core.execution` — mode switch, Local CLI agent picks, and also every BYOK field
    // keystroke since `ByokProviderForm` routes through the same `onConfigChange`) used to render
    // alongside `AdminByokSettingsFooter`'s own "Settings saved." line, stacking two confirmations
    // under one button press. Both landing on "saved" here reproduces that overlap.
    render(
      <AdminExecutionMode {...requiredAdminExecutionModeHooks}
        useAdminExecutionModeHook={() =>
          fakeExecutionModeController({
            execution: makeSlice<ExecutionConfig>(
              { ...DEFAULT_EXECUTION_CONFIG, mode: "byok" },
              { saveState: { status: "saved" } },
            ),
          })
        }
        useAdminExecutionCredentialHook={() =>
          fakeAdminExecutionCredentialController({ settingsSaveState: { status: "saved" } })
        }
      />,
    );

    expect(screen.getByText("Settings saved.")).toBeInTheDocument();
    // The generic ledger line's own text must not also be on screen — that second element is the
    // duplicate the owner saw stacked under "Save settings".
    expect(screen.queryByText("Saved.")).not.toBeInTheDocument();
  });
});

/**
 * Owner repro 2026-09-13 (`owner-screenshots-2026-09-13/29-*.png`), through the REAL `ExecutionTab`, the
 * REAL credential hook over its in-memory port, and a probe port that refuses the way the server's
 * endpoint pin does: the saved key is Google's and the form is on OpenAI.
 *
 * `SettingsUi.unit.test.tsx` runs the discovery cases through the Settings mount; the two must not disagree.
 */
describe("AdminExecutionMode — OpenAI selected while the saved key is Google's", () => {
  const OTHER_PROVIDER_COPY = "Your saved key is for a different provider. Paste a key for this one.";
  const NO_ENDPOINT_COPY = "Your saved key has no provider saved with it. Paste the key again to test it.";

  /** Renders over a LIVE execution slice, so a chip click or a pasted key re-renders the form the way the
   *  ledger slice does. Returns the probe port. */
  function renderWithKeySaved(
    byok: ByokConfig,
    { stored = GOOGLE_ADMIN_KEY, t }: { stored?: AdminExecutionCredential; t?: (key: string) => string } = {},
  ) {
    const credentialPort = createFakeAdminExecutionCredentialPort({ stored });
    const probes = createServerPinnedProbes(stored);
    function useLiveExecutionMode(): AdminExecutionModeController {
      const [value, setValue] = useState<ExecutionConfig>({ ...DEFAULT_EXECUTION_CONFIG, mode: "byok", byok });
      return fakeExecutionModeController({ port: { current: probes }, execution: makeSlice(value, { onChange: setValue }) });
    }
    render(
      <AdminExecutionMode {...requiredAdminExecutionModeHooks}
        useAdminExecutionModeHook={useLiveExecutionMode}
        useAdminExecutionCredentialHook={(input) => useAdminExecutionCredential({ input: input, port: credentialPort, useExecutionCredentialHook: useExecutionCredential }, {})}
        {...(t ? { t } : {})}
      />,
    );
    return probes;
  }

  it("asks for OpenAI's key, hides the Google key's mask, and keeps Test connection disabled", async () => {
    renderWithKeySaved(formOn(OPENAI, "gpt-4o"));

    expect(await screen.findByText(OTHER_PROVIDER_COPY, { selector: "p.assistant-save-line" })).toBeInTheDocument();
    expect(screen.queryByText("Stored on the server, encrypted. Paste a new key to replace it.")).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("••••mw4w")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Test connection" })).toBeDisabled();
  });

  it("words that ask through the screen's t", async () => {
    renderWithKeySaved(formOn(OPENAI, "gpt-4o"), {
      t: (key) => (key === OTHER_PROVIDER_COPY ? "Tu clave guardada es de otro proveedor." : key),
    });

    expect(await screen.findByText("Tu clave guardada es de otro proveedor.")).toBeInTheDocument();
  });

  it("on Google itself the saved key still counts: its mask shows and Test connection is enabled", async () => {
    renderWithKeySaved(formOn(GOOGLE, "gemini-flash-latest"));

    expect(await screen.findByPlaceholderText("••••mw4w")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Test connection" })).toBeEnabled();
    expect(screen.getByText("Stored on the server, encrypted. Paste a new key to replace it.")).toBeInTheDocument();
  });

  it("switching from Google to OpenAI with nothing typed sends no model discovery and shows no refusal", async () => {
    const user = userEvent.setup();
    const probes = renderWithKeySaved(formOn(GOOGLE, "gemini-flash-latest"));
    expect(await screen.findByPlaceholderText("••••mw4w")).toBeInTheDocument();
    await settle();
    // Google's own discovery on mount is legitimate: the key is saved for that endpoint.
    probes.listModels.mockClear();

    await user.click(screen.getByRole("tab", { name: presetFor(OPENAI).title }));
    await settle();

    expect(screen.getByText(OTHER_PROVIDER_COPY)).toBeInTheDocument();
    expect(probes.listModels).not.toHaveBeenCalled();
    expect(screen.queryByText(/Could not load live models/)).not.toBeInTheDocument();
  });

  it("then pasting a key sends exactly one model discovery, carrying that key to OpenAI", async () => {
    const user = userEvent.setup();
    const probes = renderWithKeySaved(formOn(GOOGLE, "gemini-flash-latest"));
    expect(await screen.findByPlaceholderText("••••mw4w")).toBeInTheDocument();
    await settle();
    probes.listModels.mockClear();

    await user.click(screen.getByRole("tab", { name: presetFor(OPENAI).title }));
    await user.click(apiKeyField());
    await user.paste("sk-openai-typed");
    await settle();

    expect(probes.listModels).toHaveBeenCalledTimes(1);
    expect(probes.listModels).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "sk-openai-typed", baseUrl: OPENAI }));
  });

  it("a reload with OpenAI already selected leaves no refusal on screen once the saved key's view loads", async () => {
    // The mount's discovery can go out before the saved key's view arrives (the controller cannot know the
    // key is Google's yet). Once it knows, `ExecutionTab` must drop that result rather than show it.
    renderWithKeySaved(formOn(OPENAI, "gpt-4o"));
    expect(await screen.findByText(OTHER_PROVIDER_COPY)).toBeInTheDocument();
    await settle();

    expect(screen.queryByText(/Could not load live models/)).not.toBeInTheDocument();
  });

  it("words a refused discovery with the plain-language copy, through the screen's t", async () => {
    renderWithKeySaved(formOn(GOOGLE, "gemini-flash-latest"), {
      stored: { ...GOOGLE_ADMIN_KEY, baseUrl: null },
      t: (key) => (key === NO_ENDPOINT_COPY ? "Tu clave guardada no tiene un proveedor guardado." : key),
    });

    expect(await screen.findByText(/Could not load live models: Tu clave guardada no tiene un proveedor guardado\./)).toBeInTheDocument();
    expect(screen.queryByText(/save a base URL for the credential first/)).not.toBeInTheDocument();
  });
});

describe("AdminExecutionMode — local CLI save line and BYOK write-through", () => {
  it.each([
    [{ status: "saving" } as const, "Saving…"],
    [{ status: "saved" } as const, "Saved."],
  ])("shows the ledger's %o state as one status line in Local CLI mode", (saveState, text) => {
    render(
      <AdminExecutionMode {...requiredAdminExecutionModeHooks}
        useAdminExecutionModeHook={() => fakeExecutionModeController({ execution: makeSlice<ExecutionConfig>(DEFAULT_EXECUTION_CONFIG, { saveState }) })}
        useAdminExecutionCredentialHook={() => fakeAdminExecutionCredentialController()}
      />,
    );
    expect(screen.getByText(text, { selector: "p.assistant-save-line" })).toBeInTheDocument();
  });

  it("shows a failed Local CLI save's message", () => {
    render(
      <AdminExecutionMode {...requiredAdminExecutionModeHooks}
        useAdminExecutionModeHook={() => fakeExecutionModeController({
          execution: makeSlice<ExecutionConfig>(DEFAULT_EXECUTION_CONFIG, { saveState: { status: "error", message: "Ledger write refused." } }),
        })}
        useAdminExecutionCredentialHook={() => fakeAdminExecutionCredentialController()}
      />,
    );
    expect(screen.getByText("Ledger write refused.")).toHaveClass("save-error");
  });

  it("writes a BYOK change from the credential hook back into the loaded execution config", () => {
    const execution = makeSlice<ExecutionConfig>({ ...DEFAULT_EXECUTION_CONFIG, mode: "byok" });
    let input: { byok: ByokConfig; onByokChange: (byok: ByokConfig) => void } | undefined;
    render(
      <AdminExecutionMode {...requiredAdminExecutionModeHooks}
        useAdminExecutionModeHook={() => fakeExecutionModeController({ execution })}
        useAdminExecutionCredentialHook={(received) => { input = received; return fakeAdminExecutionCredentialController(); }}
      />,
    );
    expect(input?.byok).toEqual(DEFAULT_EXECUTION_CONFIG.byok);
    const byok = { ...DEFAULT_EXECUTION_CONFIG.byok, model: "claude-x" };
    input!.onByokChange(byok);
    expect(execution.onChange).toHaveBeenCalledWith({ ...DEFAULT_EXECUTION_CONFIG, mode: "byok", byok });
  });

  it("before the ledger answers, hands the credential hook the default BYOK config and writes over the defaults", () => {
    const execution: SettingsSlice<ExecutionConfig> = { ...makeSlice<ExecutionConfig>(DEFAULT_EXECUTION_CONFIG), value: null };
    let input: { byok: ByokConfig; onByokChange: (byok: ByokConfig) => void } | undefined;
    render(
      <AdminExecutionMode {...requiredAdminExecutionModeHooks}
        useAdminExecutionModeHook={() => fakeExecutionModeController({ execution })}
        useAdminExecutionCredentialHook={(received) => { input = received; return fakeAdminExecutionCredentialController(); }}
      />,
    );
    expect(screen.getByText("Loading execution settings…")).toBeInTheDocument();
    expect(input?.byok).toEqual(DEFAULT_EXECUTION_CONFIG.byok);
    input!.onByokChange(DEFAULT_EXECUTION_CONFIG.byok);
    expect(execution.onChange).toHaveBeenCalledWith(DEFAULT_EXECUTION_CONFIG);
  });
});

describe("AdminExecutionMode — deployed site", () => {
  it("explains that Local CLI is hidden on a deployed (production) site and BYOK is used", async () => {
    render(
      <RealAdminExecutionMode {...requiredAdminExecutionModeHooks}
        useExecutionPolicy={(input) => useTovuExecutionPolicy(input, { desktop: false, loadRuntime: async () => ({ mode: "production" as const }) })}
        useAdminExecutionModeHook={() => fakeExecutionModeController()}
        useAdminExecutionCredentialHook={() => fakeAdminExecutionCredentialController()}
      />,
    );
    expect(await screen.findByText("Local CLI is hidden on deployed sites for now. BYOK is used; your saved choice is unchanged.")).toHaveAttribute("role", "status");
  });
});

describe("AdminExecutionMode — Tools tab", () => {
  const toolsPanel = <p>Tools panel body</p>;
  const mount = (execution: SettingsSlice<ExecutionConfig>, panel?: typeof toolsPanel) => render(
    <AdminExecutionMode {...requiredAdminExecutionModeHooks}
      useAdminExecutionModeHook={() => fakeExecutionModeController({ execution })}
      useAdminExecutionCredentialHook={() => fakeAdminExecutionCredentialController()}
      {...(panel ? { toolsPanel: panel } : {})}
    />,
  );

  it("has the two tabs it always had when no tools panel is given", () => {
    mount(makeSlice<ExecutionConfig>(DEFAULT_EXECUTION_CONFIG));
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(screen.queryByRole("tab", { name: /^Tools/ })).not.toBeInTheDocument();
  });

  it("adds a Tools tab that shows the panel and saves nothing, with the saved mode left as it was", async () => {
    const execution = makeSlice<ExecutionConfig>({ ...DEFAULT_EXECUTION_CONFIG, mode: "local-cli" });
    mount(execution, toolsPanel);
    expect(screen.queryByText("Tools panel body")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: /^Tools/ }));
    expect(screen.getByText("Tools panel body")).toBeInTheDocument();
    expect(within(screen.getByRole("tab", { name: /^Tools/ })).getByText("What the assistant can use")).toBeInTheDocument();
    expect(execution.onChange).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("tab", { name: /^API key/ }));
    expect(screen.queryByText("Tools panel body")).not.toBeInTheDocument();
  });

  it("keeps the save line and the Local CLI controls off the Tools tab while Local CLI is the saved mode", async () => {
    // They belong to the Local CLI tab. They used to follow the saved mode, so they also showed under Tools.
    render(
      <AdminExecutionMode {...requiredAdminExecutionModeHooks}
        useAdminExecutionModeHook={() => fakeExecutionModeController({
          execution: makeSlice<ExecutionConfig>({ ...DEFAULT_EXECUTION_CONFIG, mode: "local-cli" }, { saveState: { status: "saved" } }),
        })}
        useAdminExecutionCredentialHook={() => fakeAdminExecutionCredentialController()}
        localCliFooter={<p>CLI process controls</p>}
        toolsPanel={toolsPanel}
      />,
    );
    expect(screen.getByText("CLI process controls")).toBeInTheDocument();
    expect(screen.getByText("Saved.", { selector: "p.assistant-save-line" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: /^Tools/ }));
    expect(screen.getByText("Tools panel body")).toBeInTheDocument();
    expect(screen.queryByText("CLI process controls")).not.toBeInTheDocument();
    expect(screen.queryByText("Saved.")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: /^Local CLI/ }));
    expect(screen.getByText("CLI process controls")).toBeInTheDocument();
  });

  it("still reaches the tools when the saved settings failed to load", async () => {
    // A failed read falls back to the default settings with the error beside them (see `useSettingsSlice`),
    // so the tabs render and the switches are not stuck behind the loading line.
    mount(makeSlice<ExecutionConfig>(DEFAULT_EXECUTION_CONFIG, { loadError: "Could not load saved settings." }), toolsPanel);
    expect(screen.getByText("Could not load saved settings.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: /^Tools/ }));
    expect(screen.getByText("Tools panel body")).toBeInTheDocument();
  });

  it("shows only the loading line, with no tabs, while the settings are still loading", () => {
    mount({ ...makeSlice<ExecutionConfig>(DEFAULT_EXECUTION_CONFIG), value: null }, toolsPanel);
    expect(screen.getByText("Loading execution settings…")).toBeInTheDocument();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });
});

describe("AdminExecutionMode — paste-and-Connect and the Local CLI footer", () => {
  const byokConfig: ExecutionConfig = { ...DEFAULT_EXECUTION_CONFIG, mode: "byok" };
  const localCliConfig: ExecutionConfig = { ...DEFAULT_EXECUTION_CONFIG, mode: "local-cli" };
  const footer = <p>CLI process controls</p>;

  it.each([
    ["byok", byokConfig, false],
    ["local-cli", localCliConfig, true],
  ] as const)("shows the Local CLI footer only on the Local CLI tab (%s)", (_mode, config, shown) => {
    render(
      <AdminExecutionMode {...requiredAdminExecutionModeHooks}
        useAdminExecutionModeHook={() => fakeExecutionModeController({ execution: makeSlice<ExecutionConfig>(config) })}
        useAdminExecutionCredentialHook={() => fakeAdminExecutionCredentialController()}
        localCliFooter={footer}
      />,
    );
    expect(screen.queryByText("CLI process controls") !== null).toBe(shown);
  });

  it("puts the key box and Connect on the API key tab, with the full form under Advanced", () => {
    render(
      <AdminExecutionMode {...requiredAdminExecutionModeHooks}
        useAdminExecutionModeHook={() => fakeExecutionModeController({ execution: makeSlice<ExecutionConfig>(byokConfig) })}
        useAdminExecutionCredentialHook={() => fakeAdminExecutionCredentialController()}
      />,
    );
    expect(screen.getByLabelText("Paste your API key")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();
    expect(screen.getByText("Advanced").closest("details")).not.toHaveAttribute("open");
  });

  it("removes the key for the selected provider through the injected removal", async () => {
    const removeAdminExecutionKeyFn = vi.fn(async () => {});
    const config: ExecutionConfig = { ...byokConfig, byok: { ...byokConfig.byok, model: "chosen-model" } };
    render(
      <AdminExecutionMode {...requiredAdminExecutionModeHooks}
        useAdminExecutionModeHook={() => fakeExecutionModeController({ execution: makeSlice<ExecutionConfig>(config) })}
        useAdminExecutionCredentialHook={() => fakeAdminExecutionCredentialController({
          stored: { isSet: true, masked: "••••0000", protocol: config.byok.protocol, providerId: config.byok.providerId,
            baseUrl: config.byok.baseUrl, model: "chosen-model", maxTokens: null, updatedAt: null },
        })}
        removeAdminExecutionKeyFn={removeAdminExecutionKeyFn}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Remove key" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(removeAdminExecutionKeyFn).toHaveBeenCalledExactlyOnceWith({ providerId: config.byok.providerId });
  });
});
