import { orFallback } from "@jini-ai/core/errors/idioms";
import type { PluginCredentialCard } from "@jini-ai/core/contracts/credentials";
import type { OriginRegistryPort } from "@jini-ai/core/contracts/server/verified-origin";
import { memberLoginCallbackUrl } from "@jini-ai/user-management/member-login/oidc-login";
import { LOGIN_PROVIDERS_FILENAME } from "@jini-ai/user-management/member-login/providers";
import { parseLoginProviders } from "@jini-ai/user-management/server";
import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import type { TrustedPluginPackage } from "#src/features/agent-plugins/lifecycle";

type ReadFile = (required: { plugin: TrustedPluginPackage; filename: string }) => Promise<string>;

/** The sign-in provider this plugin declares for this key card, or undefined. Most plugins declare none. */
async function loginProviderFor({ plugin, target, readFile }: { plugin: TrustedPluginPackage; target: string; readFile: ReadFile }, _options = {}): Promise<string | undefined> {
  return orFallback({
    work: async () => {
      const parsed = parseLoginProviders({ raw: await readFile({ plugin, filename: LOGIN_PROVIDERS_FILENAME }) });
      return parsed.ok ? parsed.descriptors.find(provider => provider.credentialCardTarget === target)?.id : undefined;
    },
    fallback: undefined,
    step: "optional plugin login provider manifest",
  });
}

/** Show a sign-in provider's key card the redirect URI the server will actually send, so nobody has to
 * assemble it by hand. The card stays as shipped when no site address is configured.
 * @complexity O(providers in one plugin).
 */
export async function withLoginCallbackUrl({ plugin, card, workspaceId, origin, readFile, warn }: {
  plugin: TrustedPluginPackage; card: PluginCredentialCard; workspaceId: string; origin: OriginRegistryPort; readFile: ReadFile; warn: (message: string) => void;
}, _options = {}): Promise<PluginCredentialCard> {
  const providerId = await loginProviderFor({ plugin, target: card.providerId, readFile });
  if (providerId === undefined) return card;
  try {
    const url = await memberLoginCallbackUrl({ origin, workspaceId, providerId });
    return { ...card, intro: [card.intro, `Authorized redirect URI: ${url}`].filter(Boolean).join(' ') };
  } catch (error) {
    warn(`No redirect URI shown on the '${card.providerId}' card. Cause: ${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)}`);
    return card;
  }
}
