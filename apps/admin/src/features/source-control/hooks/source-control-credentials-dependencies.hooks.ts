import { useSourceControlCredentials as useJiniSourceControlCredentials } from "@jini-ai/devops/source-control/react/hooks/use-source-control-credentials.hooks";
import { classifyCredentialSubmitError } from "../../../lib/shell-collaborators";
import { translateCredentialMessage } from "@tovu/contracts/credential-copy";
import { credentialDraftError } from "@/lib/credential-copy";
import { describeApiError } from "@/lib/admin-http/request";
import { localizeSourceControlProviders } from "@jini-ai/admin/shell/lib/descriptor-i18n";
import { useFetchQuery } from "@jini-ai/ui/fetch-query";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { sourceControlCredentialSaveErrorMessage, sourceControlCredentialsLoadErrorMessage } from "@jini-ai/admin/source-control/source-control-i18n";
import { t as defaultT } from "../source-control-host-i18n";
import type { Translate } from "@jini-ai/core/text";
import type { AdminSourceControlConnectionInput, AdminSourceControlCredentialsSnapshot, AdminSourceControlProvidersSnapshot } from "@jini-ai/admin/source-control/api/source-control-api.types";
import { sourceControlApi } from "@/features/source-control/source-control-host-ports";
import type { SourceControlCredentialsPort } from "@jini-ai/admin/source-control/host/hooks/source-control-credentials-port.hooks";

/**
 * @file The live {@link SourceControlCredentialsPort} binding.
 *
 * Calls the shared `api.*` methods (`listSourceControlCredentials`/`createSourceControlCredential`/
 * `updateSourceControlCredential`/`deleteSourceControlCredential`, `lib/api.ts`) instead of
 * reimplementing fetch plumbing locally — this file previously carried its own `sourceControlRequest`
 * built to match `request<T>()`'s observable behavior byte for byte, because `lib/api.ts` was
 * outside an earlier dispatch's file boundary before `POST/GET/PUT .../system/source-control/
 * credentials` existed server-side. Both now exist (this feature's backend slice, 2026-08-15), so
 * this file folds onto the same shared helper every other feature already uses — a mechanical move,
 * not a behavior change, since the four calls below are byte-identical in shape to what the local
 * reimplementation produced.
 */

/** The live implementation, as a module-level singleton — matches
 *  `publish-credentials-dependencies.hooks.ts`'s `defaultPublishCredentialsPort`. */
export const defaultSourceControlCredentialsPort: SourceControlCredentialsPort = {
  listProviders: () => sourceControlApi.listSourceControlProviders(),
  listCredentials: () => sourceControlApi.listSourceControlCredentials(),
  createCredential: (input: { label: string; connection: AdminSourceControlConnectionInput; isDefault?: boolean }) =>
    sourceControlApi.createSourceControlCredential(input).then((res) => res.credential),
  updateCredential: ({ id, input }, _optional = {}) =>
    sourceControlApi.updateSourceControlCredential({ id, input }).then((res) => res.credential),
  deleteCredential: ({ id }, _optional = {}) => sourceControlApi.deleteSourceControlCredential({ id }),
};

/** An in-memory {@link SourceControlCredentialsPort} for tests. Each of the four calls defaults to a
 *  neutral, overridable stub — matches `createFakePublishCredentialsPort`'s per-call override shape. */
export function createFakeSourceControlCredentialsPort(
  overrides: {
    listProviders?: SourceControlCredentialsPort["listProviders"];
    listCredentials?: SourceControlCredentialsPort["listCredentials"];
    createCredential?: SourceControlCredentialsPort["createCredential"];
    updateCredential?: SourceControlCredentialsPort["updateCredential"];
    deleteCredential?: SourceControlCredentialsPort["deleteCredential"];
  } = {}
): SourceControlCredentialsPort {
  const emptySnapshot: AdminSourceControlCredentialsSnapshot = { credentials: [] };
  const noProviders: AdminSourceControlProvidersSnapshot = { providers: [], switchedOff: [], refusals: [] };
  return {
    listProviders: overrides.listProviders ?? (() => Promise.resolve(noProviders)),
    listCredentials: overrides.listCredentials ?? (() => Promise.resolve(emptySnapshot)),
    createCredential:
      overrides.createCredential ?? (() => Promise.reject(new Error("createCredential not stubbed for this test"))),
    updateCredential:
      overrides.updateCredential ?? (() => Promise.reject(new Error("updateCredential not stubbed for this test"))),
    deleteCredential: overrides.deleteCredential ?? (() => Promise.resolve()),
  };
}

export function useSourceControlCredentials({ port, t, locale }: { port: SourceControlCredentialsPort; t: Translate; locale: string }, _options = {}) {
  return useJiniSourceControlCredentials({ port, t, locale, useFetchQueryHook: useFetchQuery, localizeSourceControlProviders, credentialDraftError, translateCredentialMessage, describeApiError, sourceControlCredentialsLoadErrorMessage, sourceControlCredentialSaveErrorMessage, classifyCredentialSubmitError });
}

/**
 * Binds the real `/api/.../system/source-control/credentials` client, and a `t` bound to the real
 * resolved locale — the zero-argument half of the `useX(dependencies)` / `useWiredX()` pair, same
 * shape the deployment tab's `STATIC_SITE_TAB_PROPS.hooks.usePublishCredentialsHook` uses.
 */
export function useWiredSourceControlCredentials() {
  const locale = useAdminLocale();
  const t = (key: string): string => defaultT({ locale: locale, key: key });
  return useSourceControlCredentials({ port: defaultSourceControlCredentialsPort, t: t, locale: locale });
}
