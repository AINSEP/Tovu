import type { TokenStorePort } from "@jini-ai/core/gated-mutations";

/** Count is a host diagnostic for the concrete memory and database stores. */
export type CountedTokenStore = TokenStorePort & { count(required: Record<string, never>): Promise<number> };

/** Bind storage without splitting its atomic transitions. O(1) plus storage I/O. */
export function adaptTokenStore(required: { store: TokenStorePort }, _optional = {}): TokenStorePort {
  const { store } = required;
  return {
    save: request => store.save(request),
    findByToken: request => store.findByToken(request),
    tryRedeem: request => store.tryRedeem(request),
    expire: async request => {
      if (typeof store.expire !== "function") throw new Error("atomic confirmation-token expiry is not configured");
      await store.expire(request);
    },
  };
}
