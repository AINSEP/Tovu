import catalog from '@jini-ai/plugin-catalog/catalog' with { type: 'json' };
import type { ProviderPluginPorts } from './provider-plugins.js';
import { formatErrorForLog, type ToolRegistration } from '@jini-ai/core';
import { TOVU_ERROR_REDACTION_OPTIONS } from '@tovu/contracts/secret-redaction';
import { readCommerceConfiguration } from '@jini-ai/commerce';
import type { KernelProviderRegistry, RegisteredProvider } from '@jini-ai/commerce/payments/kernel';
import type { SettingsRepoPort } from '@jini-ai/core/settings';

interface ProviderChoiceRequired extends Pick<ProviderPluginPorts, 'installedPayments'> {
  registration: ToolRegistration; providers: KernelProviderRegistry; warn: (message: string) => void;
  settingsRepo: SettingsRepoPort; settingsReady: Promise<unknown>; workspaceId: string;
}

// The catalog has provider plugin names, while the live adapter knows the checkout display name.
// Match on plugin identity so an installed provider is never also offered as missing.
async function paymentInventory(required: ProviderChoiceRequired, live: readonly RegisteredProvider[], selected?: string) {
  const installed = new Map<string, { name: string; installed: boolean; configured: boolean }>();
  for (const { pluginId, provider } of live) {
    installed.set(pluginId, { name: provider.displayName, installed: true, configured: provider.id === selected });
  }
  const discovered = await required.installedPayments?.() ?? [];
  for (const { pluginId, id, name } of discovered) {
    if (!installed.has(pluginId)) installed.set(pluginId, { name, installed: true, configured: id === selected });
  }
  for (const plugin of catalog) {
    if (plugin.kind !== 'provider' || plugin.contract.id !== 'payments' || installed.has(plugin.id)) continue;
    const name = plugin.description.replace(/ payments provider$/i, '');
    installed.set(plugin.id, { name, installed: false, configured: false });
  }
  return [...installed.values()];
}

// A failed manifest scan must not erase the existing provider selection or label a plugin absent.
async function inventoryFields(required: ProviderChoiceRequired, live: readonly RegisteredProvider[], selected?: string) {
  try {
    return { paymentProviders: await paymentInventory(required, live, selected) };
  } catch (error) {
    required.warn(`Payment providers could not be listed. Cause: ${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)}`);
    return {};
  }
}

type CheckoutStatus = Record<string, unknown> & {
  checkout?: { active: boolean; ready: boolean; reason: string | null };
};

// Activation storage can fail while reading the provider configuration succeeds.
function withActivationFailure(status: CheckoutStatus, reason: string | null | undefined) {
  if (!reason || status.checkout?.active !== false) return status;
  return { ...status, checkout: { ...status.checkout, ready: false, reason } };
}

/**
 * The shared status tool says which providers are installed, not which one the owner set up, so a
 * chat could not answer that. Adds yes/no and the provider's name only: never account or key data.
 * An unreadable setting leaves the field out rather than answering "no".
 */
export function withPaymentProviderChoice(required: ProviderChoiceRequired, { unreadableActivation }: { unreadableActivation?: () => string | null } = {}): ToolRegistration {
  const { registration, providers, warn } = required;
  return { ...registration, handler: async context => {
    // The wrapped handler runs first: it is what checks the caller's permission.
    const status = await registration.handler(context) as CheckoutStatus;
    const result = withActivationFailure(status, unreadableActivation?.());
    try {
      await required.settingsReady;
      const chosen = await readCommerceConfiguration(required);
      const live = providers.list();
      const providerId = chosen?.providerId;
      const installed = live.find(({ provider }) => provider.id === providerId);
      const inventory = await inventoryFields(required, live, providerId);
      return { ...result, ...inventory, paymentProvider: { configured: chosen !== null, provider: installed?.provider.displayName ?? providerId ?? null } };
    } catch (error) {
      warn(`The payment provider setting could not be read. Cause: ${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)}`);
      return result;
    }
  } };
}
