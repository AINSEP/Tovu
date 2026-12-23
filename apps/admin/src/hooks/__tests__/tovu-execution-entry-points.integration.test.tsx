import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { useTovuSettingsExecution } from "@/hooks/use-tovu-execution-adapters.hooks";
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecutionConfig, ExecutionPort } from '@jini-ai/core/contracts/execution';
import { SettingsUi } from '@jini-ai/admin/screens/settings/SettingsUi';
import { hooks as settingsHooks, kit as settingsKit, deps as settingsDeps } from '@/features/settings/SettingsUi';
import type { SettingsUiController } from '@/features/settings/hooks/use-settings-ui.hooks';
import { AdminExecutionMode } from '@/features/ai-assistant/AiAssistant';
import type { AdminExecutionCredentialController } from '../use-admin-execution-credential.hooks';
import { AssistantDock } from '@/components/AssistantDock/AssistantDock';
import { DEFAULT_EXECUTION_CONFIG } from '@/lib/execution-settings';
import type { SettingsSlice } from "@jini-ai/ui/panel-kit";
import { DEFAULT_APPEARANCE, DEFAULT_INTERFACE } from "../../lib/admin-settings-defaults";
import { DEFAULT_INSTRUCTIONS, DEFAULT_PRIVACY } from "@jini-ai/admin/core/settings-tabs";
import { DEFAULT_NOTIFICATIONS_PREFERENCES as DEFAULT_NOTIFICATIONS } from "@jini-ai/ui";
import { ADMIN_LOCALES } from "@tovu/contracts/admin-locales";
import { emptyComposerCapabilityProjection } from '@jini-ai/admin/screens/plugins/composer-capabilities';
import { useTovuExecutionPolicy } from '../use-tovu-execution-policy.hooks';
import { DEPLOYED_LOCAL_CLI_NOTE } from '@/lib/tovu-execution-policy';
import { t } from '@jini-ai/admin/screens/settings/settings-execution-i18n';
import { DOCK_DEEP_LINK_OFF } from "../../components/AssistantDock/__tests__/deep-link-off";

const requiredAdminExecutionModeHooks = {
  useAdminLocaleHook: useAdminLocale,
  useTovuSettingsExecutionHook: useTovuSettingsExecution,
};

let style: HTMLStyleElement;
beforeEach(() => {
  // Vitest disables imported CSS. Apply the actual host sheet so visibility assertions include
  // the portaled picker rather than asserting data attributes in a look-alike component.
  style = document.createElement('style');
  style.textContent = readFileSync('src/styles/local-cli-policy.css', 'utf8');
  document.head.append(style);
});
afterEach(() => { style.remove(); localStorage.clear(); });

const saved = { ...DEFAULT_EXECUTION_CONFIG, localCli: { agentId: 'codex' } };
const useDeployed: typeof useTovuExecutionPolicy = (input) => useTovuExecutionPolicy(input, { desktop: false, loadRuntime: async () => ({ mode: 'production' }) });
const useLocal: typeof useTovuExecutionPolicy = (input) => useTovuExecutionPolicy(input, { desktop: false, loadRuntime: async () => ({ mode: 'local' }) });
function slice<T>(value: T): SettingsSlice<T> {
  return { value, onChange: vi.fn(), loadError: null, saveState: { status: 'idle' }, refresh: vi.fn() };
}
function executionPort(): ExecutionPort {
  return { detectLocalAgents: vi.fn(async () => [{ id: 'codex', label: 'Codex', installed: true }]), testConnection: async () => ({ ok: true }) };
}
function credential(): AdminExecutionCredentialController {
  return {
    stored: null, apiKeyStoredExternally: false, apiKeyPlaceholder: undefined,
    storedKeyIsForOtherEndpoint: false, canDiscoverModels: false,
    saveState: { status: 'idle' }, settingsSaveState: { status: 'idle' },
    canSaveKey: false, saveKey: vi.fn(async () => {}), saveSettings: vi.fn(async () => {}),
    legacyKey: null, migrateLegacyKey: vi.fn(async () => {}), dismissLegacyPrompt: vi.fn(),
  };
}

it('Settings AI agent hides CLI, renders BYOK and preserves saved mode on provider edits', async () => {
  const execution = slice<ExecutionConfig>(saved);
  const port = executionPort();
  const controller = {
    memoryTopTab: 'memories', setMemoryTopTab: vi.fn(), port, execution,
    instructions: slice(DEFAULT_INSTRUCTIONS), notifications: slice(DEFAULT_NOTIFICATIONS),
    privacy: slice(DEFAULT_PRIVACY), appearance: slice(DEFAULT_APPEARANCE),
    language: slice('en'), interface: slice(DEFAULT_INTERFACE),
    loading: false, loadError: null, save: { status: 'idle' },
  } as SettingsUiController;
  render(<SettingsUi kit={settingsKit} deps={settingsDeps} hooks={{ ...settingsHooks, useSettingsUiHook: () => controller, useAdminExecutionCredentialHook: credential, useExecutionPolicy: useDeployed }} />);
  await screen.findByText(DEPLOYED_LOCAL_CLI_NOTE);
  expect(screen.queryByRole('tab', { name: /^Local CLI/ })).not.toBeInTheDocument();
  expect(screen.getByRole('tab', { name: /^API key/ })).toHaveAttribute('aria-selected', 'true');
  expect(screen.queryByText('Choose Local CLI or BYOK.')).not.toBeInTheDocument();
  expect(port.detectLocalAgents).not.toHaveBeenCalled();
  expect(execution.onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('tab', { name: 'OpenAI' }));
  expect(execution.onChange).toHaveBeenCalledOnce();
  expect(vi.mocked(execution.onChange).mock.calls[0][0].mode).toBe('local-cli');
  expect(vi.mocked(execution.onChange).mock.calls[0][0].byok.providerId).toBe('openai');
});

it('AI Assistant execution panel applies the same gate and note without detection or writes', async () => {
  const execution = slice<ExecutionConfig>(saved), port = executionPort();
  render(<AdminExecutionMode {...requiredAdminExecutionModeHooks} useAdminExecutionModeHook={() => ({ port: { current: port }, execution })} useAdminExecutionCredentialHook={credential} useExecutionPolicy={useDeployed} />);
  await screen.findByText(DEPLOYED_LOCAL_CLI_NOTE);
  expect(screen.queryByRole('tab', { name: /^Local CLI/ })).not.toBeInTheDocument();
  expect(screen.getByRole('tab', { name: /^API key/ })).toHaveAttribute('aria-selected', 'true');
  expect(port.detectLocalAgents).not.toHaveBeenCalled();
  expect(execution.onChange).not.toHaveBeenCalled();
});

it('local dev retains the CLI tab, selected agent list and discovery', async () => {
  const port = executionPort();
  render(<AdminExecutionMode {...requiredAdminExecutionModeHooks} useAdminExecutionModeHook={() => ({ port: { current: port }, execution: slice<ExecutionConfig>(saved) })} useAdminExecutionCredentialHook={credential} useExecutionPolicy={useLocal} />);
  const tab = await screen.findByRole('tab', { name: /^Local CLI/ });
  await waitFor(() => expect(tab).toHaveAttribute('aria-selected', 'true'));
  expect(await screen.findByText('Codex')).toBeVisible();
  expect(port.detectLocalAgents).toHaveBeenCalledOnce();
  expect(screen.queryByText(DEPLOYED_LOCAL_CLI_NOTE)).not.toBeInTheDocument();
});

it('deployed composer hides the portaled Local CLI row and code-agent list, even for a saved CLI', async () => {
  const runtime = { listAgents: vi.fn(async () => [{ id: 'codex', name: 'Codex', available: true }]), rescanAgents: vi.fn(async () => []), daemonOnline: vi.fn(async () => true) };
  const write = vi.fn();
  render(<AssistantDock {...DOCK_DEEP_LINK_OFF}
    useExecutionPolicy={useDeployed} useAdminLocale={() => 'en'}
    useExecutionConfig={() => ({ executionConfig: saved, executionConfigRef: { current: saved }, setExecutionConfig: write, handleExecutionModeChange: write, hasStoredAdminKey: true, configLoaded: true })}
    useChats={() => ({ conversations: [], activeId: null, paneKey: 'deployed-test', initialMessages: [], select: vi.fn(), create: vi.fn(), remove: vi.fn(), rename: vi.fn(), onMessagesChange: vi.fn(), persistUserTurn: async () => {}, ensureConversationId: async () => null })}
    useByokRuntime={() => ({ byokRuntime: { model: 'test-model', models: [] }, handleByokModelChange: vi.fn() })}
    useLocalCliSelection={() => ({ localCliSelection: { agentId: 'codex' }, handleLocalCliSelectionChange: write })}
    useRuntimeAccess={() => runtime}
    useComposerCapabilities={() => ({ composerCapabilities: emptyComposerCapabilityProjection() })}
    useAssistantTransport={() => ({ startRun: vi.fn(async () => ({ runId: 'test' })), stopRun: async () => {}, reattachRun: async () => {}, fetchRunStatus: async () => null })}
    useAttachmentUploader={() => async () => []} useAttachmentValidator={() => async () => []}
  />);
  await screen.findByText(DEPLOYED_LOCAL_CLI_NOTE);
  fireEvent.click(screen.getByRole('button', { name: 'Choose agent' }));
  const dialog = await screen.findByRole('dialog', { name: 'Choose agent' });
  // The kit portals every dialog into its own overlay root, which is itself a direct child of <body>:
  // still entirely outside the composer, so a clipped dock can never hide it.
  expect(dialog.parentElement).toHaveAttribute('data-jini-part', 'kit.overlay');
  expect(dialog.parentElement?.parentElement).toBe(document.body);
  expect(screen.queryByRole('button', { name: 'Use Local CLI offline' })).not.toBeInTheDocument();
  expect(screen.getByText('Use Local CLI').closest('button')).not.toBeVisible();
  expect(screen.getByRole('button', { name: 'Use API · BYOK' })).toBeVisible();
  expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
  expect(screen.queryByText('Code agent')).not.toBeInTheDocument();
  expect(runtime.listAgents).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

/** A runtime read the test settles by hand, so the moment before the answer can be observed. */
function heldRuntime() {
  let settle!: { answer: (mode: 'local' | 'production') => void; fail: () => void };
  const read = new Promise<{ mode: 'local' | 'production' }>((resolve, reject) => {
    settle = { answer: (mode) => resolve({ mode }), fail: () => reject(new Error('offline')) };
  });
  const usePolicy: typeof useTovuExecutionPolicy = (input) => useTovuExecutionPolicy(input, { desktop: false, loadRuntime: () => read });
  return { usePolicy, settle };
}
function settingsController({ port, execution }: { port: ExecutionPort; execution: SettingsSlice<ExecutionConfig> }) {
  return {
    memoryTopTab: 'memories', setMemoryTopTab: vi.fn(), port, execution,
    instructions: slice(DEFAULT_INSTRUCTIONS), notifications: slice(DEFAULT_NOTIFICATIONS),
    privacy: slice(DEFAULT_PRIVACY), appearance: slice(DEFAULT_APPEARANCE),
    language: slice('en'), interface: slice(DEFAULT_INTERFACE),
    loading: false, loadError: null, save: { status: 'idle' },
  } as SettingsUiController;
}
const discoveringCredential = () => ({ ...credential(), apiKeyStoredExternally: true, canDiscoverModels: true });
interface MountInput {
  port: ExecutionPort;
  usePolicy: typeof useTovuExecutionPolicy;
  config?: ExecutionConfig;
  useCredential?: () => AdminExecutionCredentialController;
}
const credentialReadAs = (status: 'pending' | 'settled') => () => ({ ...discoveringCredential(), credentialRead: { status, missingKey: false } });
/** Both screens hold one controller across renders, as the real hooks do. */
const screens = {
  Settings: ({ port, usePolicy, config = saved, useCredential = discoveringCredential }: MountInput) => {
    const controller = settingsController({ port, execution: slice<ExecutionConfig>(config) });
    render(<SettingsUi kit={settingsKit} deps={settingsDeps} hooks={{ ...settingsHooks, useSettingsUiHook: () => controller, useAdminExecutionCredentialHook: useCredential, useExecutionPolicy: usePolicy }} />);
  },
  'AI Assistant': ({ port, usePolicy, config = saved, useCredential = discoveringCredential }: MountInput) => {
    const controller = { port: { current: port }, execution: slice<ExecutionConfig>(config) };
    render(<AdminExecutionMode {...requiredAdminExecutionModeHooks} useAdminExecutionModeHook={() => controller} useAdminExecutionCredentialHook={useCredential} useExecutionPolicy={usePolicy} />);
  },
};

describe.each(Object.entries(screens))('%s asks a provider for models only for a mode that applies', (_name, mount) => {
  const listingPort = () => {
    const listModels = vi.fn(async () => ['model-a']);
    return { port: { ...executionPort(), listModels }, listModels };
  };

  it('never asks when a saved Local CLI choice turns out to apply', async () => {
    const { port, listModels } = listingPort();
    const { usePolicy, settle } = heldRuntime();
    mount({ port, usePolicy });
    await screen.findByRole('tab', { name: /^API key/ });
    await act(async () => {});
    expect(listModels).not.toHaveBeenCalled();
    await act(async () => settle.answer('local'));
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Local CLI/ })).toHaveAttribute('aria-selected', 'true'));
    expect(await screen.findByText('Codex')).toBeVisible();
    expect(port.detectLocalAgents).toHaveBeenCalledOnce();
    expect(listModels).not.toHaveBeenCalled();
  });

  it.each(['production', 'failed'] as const)('asks once the BYOK fallback is certain (%s)', async (outcome) => {
    const { port, listModels } = listingPort();
    const { usePolicy, settle } = heldRuntime();
    mount({ port, usePolicy });
    await act(async () => {});
    expect(listModels).not.toHaveBeenCalled();
    await act(async () => { if (outcome === 'failed') settle.fail(); else settle.answer(outcome); });
    await waitFor(() => expect(listModels).toHaveBeenCalledOnce());
  });

  it('waits for the first saved-key lookup before asking, then asks once it has settled', async () => {
    const pending = listingPort();
    mount({ port: pending.port, usePolicy: useDeployed, config: { ...saved, mode: 'byok' }, useCredential: credentialReadAs('pending') });
    await act(async () => {});
    expect(pending.listModels).not.toHaveBeenCalled();
    cleanup();

    const settled = listingPort();
    mount({ port: settled.port, usePolicy: useDeployed, config: { ...saved, mode: 'byok' }, useCredential: credentialReadAs('settled') });
    await waitFor(() => expect(settled.listModels).toHaveBeenCalledOnce());
  });

  it('does not wait when BYOK is the saved choice', async () => {
    const { port, listModels } = listingPort();
    mount({ port, usePolicy: heldRuntime().usePolicy, config: { ...saved, mode: 'byok' } });
    await waitFor(() => expect(listModels).toHaveBeenCalledOnce());
  });
});

it('has an explicit translation for the saved-choice note in every offered admin locale', () => {
  for (const { code } of ADMIN_LOCALES) {
    const copy = t({ locale: code, key: DEPLOYED_LOCAL_CLI_NOTE });
    expect(copy.trim()).not.toBe('');
    if (code !== 'en') expect(copy, code).not.toBe(DEPLOYED_LOCAL_CLI_NOTE);
  }
});
