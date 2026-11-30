import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { VisitorCredentialKeyFooter, VisitorCredentialSettingsFooter, visitorCredentialKeyStatusMessage } from '../AiAssistant';
import { visitorCredentialSettingsStatusMessage } from '../rules';
import { t as translateAiAssistant } from '../ai-assistant-i18n';

afterEach(cleanup);

it('reads discovery from required args and translates the model count through options', () => {
  const t = vi.fn((key: string) => key === 'Key works — {count} models available.' ? '{count} available models' : key);
  expect(visitorCredentialKeyStatusMessage({ discovery: { status: 'ok', models: ['one', 'two'] } }, { t }))
    .toBe('2 available models');
  expect(t).toHaveBeenCalledExactlyOnceWith('Key works — {count} models available.');
  expect(visitorCredentialKeyStatusMessage({ discovery: { status: 'idle' } }))
    .toBe('Checks the key against the provider and lists the models it can use.');
  expect(visitorCredentialKeyStatusMessage({ discovery: { status: 'loading' } }))
    .toBe('Asking the provider which models this key allows…');
});

it('reads settings state from required args and keeps progress and success copy separate from key saving', () => {
  const t = (key: string) => `translated: ${key}`;
  expect(visitorCredentialSettingsStatusMessage({ settingsSaveState: { status: 'saving' } }, { t }))
    .toBe('translated: Saving…');
  expect(visitorCredentialSettingsStatusMessage({ settingsSaveState: { status: 'saved', at: null } }, { t }))
    .toBe('translated: Settings saved.');
  expect(visitorCredentialSettingsStatusMessage({ settingsSaveState: { status: 'saved', at: null } }))
    .toBe('Settings saved.');
});

it('leaves discovery and settings errors to their separate UI without translating raw failure text', () => {
  const t = vi.fn((key: string) => key);
  expect(visitorCredentialKeyStatusMessage({ discovery: { status: 'error', message: 'probe failed' } }, { t })).toBeNull();
  expect(visitorCredentialSettingsStatusMessage({ settingsSaveState: { status: 'error', message: 'save failed' } }, { t })).toBeNull();
  expect(visitorCredentialSettingsStatusMessage({ settingsSaveState: { status: 'idle' } }, { t })).toBeNull();
  expect(t).not.toHaveBeenCalled();
});

it('wires the named-args helpers into both real footers with the caller dictionary', () => {
  const t = (key: string) => translateAiAssistant({ locale: 'es', key });
  render(<>
    <VisitorCredentialKeyFooter stored={null} storedKeyIsForOtherEndpoint={false}
      saveState={{ status: 'idle' }} discovery={{ status: 'ok', models: ['one', 'two'] }} t={t} />
    <VisitorCredentialSettingsFooter dirty={false} settingsSaveState={{ status: 'saved', at: null }} saveSettings={vi.fn()} t={t} />
  </>);
  expect(screen.getByRole('status')).toHaveTextContent('La clave funciona — 2 modelos disponibles.');
  expect(screen.getByText('Configuración guardada.')).toBeInTheDocument();
  expect(screen.queryByText(t('Saved to the server, encrypted.'))).not.toBeInTheDocument();
});
