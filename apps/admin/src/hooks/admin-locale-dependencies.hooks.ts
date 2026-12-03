import { loadLanguage } from "../lib/settings-tabs";
import { DEFAULT_LOCALE } from "../lib/admin-settings-defaults";
import { LANGUAGE_NAMESPACE } from "@jini-ai/core/settings";
import { subscribeToSettingsRefresh } from "@jini-ai/admin/shell/lib/settings-refresh-bus";
import type { AdminLocalePort } from "@jini-ai/admin/shell/hooks/admin-locale-port.hooks";
import { useAdminLocale } from "@jini-ai/admin/shell/hooks/use-admin-locale.hooks";
import { useAdminBootScope } from "@jini-ai/admin/shell/lib/admin-boot-scope";
import { useFetchQuery, useInvalidate } from "@jini-ai/ui/fetch-query";

/**
 * @file The only place `use-admin-locale.hooks.ts`'s port reaches `lib/settings-tabs`/
 * `lib/settings-refresh-bus` — see `admin-locale-port.hooks.ts` for why the split exists.
 */

/** Shared fallback for the locale binding and its fake-port tests. */
export { DEFAULT_LOCALE };

/** The live implementation, as a module-level singleton — matches `theme-pages-dependencies
 *  .hooks.ts`'s `defaultThemePagesPort`. */
export const defaultAdminLocalePort: AdminLocalePort = {
  loadLanguage,
  subscribeToSettingsRefresh: ({ listener }, _options = {}) =>
    subscribeToSettingsRefresh((scope) => {
      if (scope === null || scope.includes(LANGUAGE_NAMESPACE)) listener();
    }),
};

/** Shared boot scope, cache hooks, language key and fallback; the selected port is supplied below. */
const hostAdminLocaleArgs = {
  useBootScope: useAdminBootScope,
  useFetchQuery,
  useInvalidate,
  queryPrefix: ["settings", LANGUAGE_NAMESPACE] satisfies readonly [string, string],
  fallbackLocale: DEFAULT_LOCALE,
};

/** All locale consumers share boot scope, cache keys and language refreshes. */
export function useHostAdminLocale(_required = {}, { port = defaultAdminLocalePort }: { port?: AdminLocalePort } = {}): string {
  return useAdminLocale({ ...hostAdminLocaleArgs, port });
}

/** Seed state for {@link createFakeAdminLocalePort}. */
interface FakeAdminLocalePortOptions {
  /** What `loadLanguage()` resolves to until {@link FakeAdminLocalePort.publishLocaleChange} changes
   *  it. Defaults to `DEFAULT_LOCALE`. */
  initialLocale?: string;
  /** Simulates a failed read; the shared hook retains its fallback locale. */
  loadLanguageError?: Error;
}

/** {@link createFakeAdminLocalePort}'s return type — the port plus one extra method a test uses to
 *  drive a refresh, matching `assistant-chats-dependencies.hooks.ts`'s "fake gets extra methods a
 *  real port doesn't have" precedent. */
interface FakeAdminLocalePort extends AdminLocalePort {
  /** Changes what the NEXT `loadLanguage()` call resolves to, then notifies every subscriber — as if
   *  a real, already-namespace-filtered `core.language` refresh had fired (a same-tab save or
   *  another tab's SSE echo). Lets a test assert the
   *  re-fetch-on-refresh behaviour end to end without touching the real bus or replicating its
   *  namespace-filtering rule. */
  publishLocaleChange(required: { next: string }): void;
}

/**
 * An in-memory {@link AdminLocalePort} for tests — "every port gets a fake" (see
 * `assistant-chats-dependencies.hooks.ts`).
 */
export function createFakeAdminLocalePort(options: FakeAdminLocalePortOptions = {}): FakeAdminLocalePort {
  let current = options.initialLocale ?? DEFAULT_LOCALE;
  const listeners = new Set<() => void>();

  return {
    async loadLanguage() {
      if (options.loadLanguageError) throw options.loadLanguageError;
      return current;
    },
    subscribeToSettingsRefresh({ listener }) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    publishLocaleChange({ next }) {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}
