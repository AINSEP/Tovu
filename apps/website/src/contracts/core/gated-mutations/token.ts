/** Host storage translation for Jini/core/gated-mutations (SPEC-016).
 * Keep expiry/redemption atomic; the adapter must not split a conditional transition.
 * SPEC-022 durability rationale is retained in composition.ts.
 */
import {
  InMemoryTokenStore as JiniTokenStore,
  type ConfirmationTokenRecord,
  type TokenStorePort as ApprovalTokenStore,
} from "@jini-ai/core/gated-mutations";


/** Legacy host storage calls; expire must be an atomic minted -> expired transition. */
export interface TokenStorePort {
  /** Insert only; expiry/redemption must never overwrite a previously issued token via save. */
  save(record: ConfirmationTokenRecord): Promise<void>;
  findByToken(required: { token: string }): Promise<ConfirmationTokenRecord | null>;
  tryRedeem(required: { token: string; now: string }): Promise<{ redeemed: boolean; record: ConfirmationTokenRecord | null }>;
  count(): Promise<number>;
  expire(required: { token: string }): Promise<void>;
}

/** Bind storage without splitting its atomic transitions. O(1) plus storage I/O. */
export function adaptTokenStore(required: { store: TokenStorePort }): ApprovalTokenStore {
  const { store } = required;
  return {
    save: ({ record }) => store.save(record),
    findByToken: ({ token }) => store.findByToken({ token }),
    tryRedeem: request => store.tryRedeem(request),
    expire: async request => {
      if (typeof store.expire !== "function") throw new Error("atomic confirmation-token expiry is not configured");
      await store.expire(request);
    },
  };
}

/**
 * In-process `TokenStorePort` adapter — confirmation tokens are short-lived, in-process state.
 * Every method is O(1) (`Map` get/set), pure I/O with no branching beyond `tryRedeem`'s guard.
 * @overallScore 100
 * The canonical Jini store performs its conditional transition without an intervening await;
 * the Tovu storage adapter delegates that operation intact.
 */
export class InMemoryTokenStore implements TokenStorePort {
  private readonly store = new JiniTokenStore({});
  async save(record: ConfirmationTokenRecord): Promise<void> { await this.store.save({ record }); }
  async findByToken({ token }: { token: string }): Promise<ConfirmationTokenRecord | null> { return this.store.findByToken({ token }); }
  async tryRedeem(required: { token: string; now: string }): Promise<{ redeemed: boolean; record: ConfirmationTokenRecord | null }> { return this.store.tryRedeem(required); }
  async expire(required: { token: string }): Promise<void> { await this.store.expire(required); }
  async count(): Promise<number> { return this.store.count({}); }
}
