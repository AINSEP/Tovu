import { formatErrorForLog, type ToolRegistration } from '@jini-ai/core';
import { TOVU_ERROR_REDACTION_OPTIONS } from '@tovu/contracts/secret-redaction';
import { readCommerceConfiguration } from '@jini-ai/commerce';
import type { KernelProviderRegistry } from '@jini-ai/commerce/payments/kernel';
import type { SettingsRepoPort } from '@jini-ai/core/settings';

interface ProviderChoiceRequired {
  registration: ToolRegistration; providers: KernelProviderRegistry; warn: (message: string) => void;
  settingsRepo: SettingsRepoPort; settingsReady: Promise<unknown>; workspaceId: string;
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
    const status = await registration.handler(context) as Record<string, unknown> & {
      checkout?: { active: boolean; ready: boolean; reason: string | null };
    };
    // Activation storage can fail while reading the provider configuration succeeds.
    const reason = unreadableActivation?.();
    const result = reason && status.checkout?.active === false
      ? { ...status, checkout: { ...status.checkout, ready: false, reason } } : status;
    try {
      await required.settingsReady;
      const chosen = await readCommerceConfiguration(required);
      const installed = providers.list().find(({ provider }) => provider.id === chosen?.providerId);
      return { ...result, paymentProvider: { configured: chosen !== null, provider: installed?.provider.displayName ?? chosen?.providerId ?? null } };
    } catch (error) {
      warn(`The payment provider setting could not be read. Cause: ${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)}`);
      return result;
    }
  } };
}
