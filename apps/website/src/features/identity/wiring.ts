import type { MfaStore, PasskeyStore, RecoveryCodeStore } from "@jini-ai/user-management/server";
// Shared identity boundaries: Jini/packages/user-management/src/core/index.ts and Jini/packages/user-management/src/server/index.ts.
import { assertVersionedWrite } from "@jini-ai/core/optimistic-concurrency";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
// Catalog/migration rationale: Jini/packages/user-management/src/core/builtin-permissions.ts.
import type { Clock as ClockPort, IdGenerator as IdGeneratorPort, UUID } from "@jini-ai/core/primitives";
import type { ContentKernel } from "../../platform/db/content-kernel.js";
import { authorize as authorizeCore } from "@jini-ai/user-management/server";
import { Argon2PasswordHasher, loadArgon2Binding } from "@jini-ai/user-management/server";
import { migrateDeprecatedPermissionGrants } from "@jini-ai/user-management/server";
import { applyBuiltinRoleGrants } from "@jini-ai/user-management/identity/builtin-role-grants";
import type { PermissionGrantRegistry } from "@jini-ai/user-management/identity/permission-grants";
import type { IdentityRepos, PasswordHasherPort } from "@jini-ai/core/contracts/site/user-management";
import { InMemoryPolicyPermissionRepo, InMemoryPolicyRepo, InMemoryPrincipalPolicyRepo, InMemoryPrincipalRepo, InMemoryPrincipalRoleRepo, InMemoryRolePolicyRepo, InMemoryRoleRepo, InMemorySessionRepo, InMemoryUserRepo } from "@jini-ai/user-management/server";
import { InMemoryApiKeyRepo } from "@jini-ai/user-management/identity/repo.memory";
import { ScryptApiKeySecretHasher } from "@jini-ai/user-management/identity/api-key-secret";
import type { ApiKeyRepoPort, ApiKeySecretHasherPort } from "@jini-ai/user-management/identity/api-key-types";
import type { RemoveUserFn } from "@jini-ai/user-management/identity/delete-user-service";
import {
  createMfaStore,
  createPasskeyStore,
  createRecoveryCodeStore,
  SqliteApiKeyRepo,
  SqlitePolicyPermissionRepo,
  SqlitePolicyRepo,
  SqlitePrincipalPolicyRepo,
  SqlitePrincipalRepo,
  SqlitePrincipalRoleRepo,
  SqliteRolePolicyRepo,
  SqliteRoleRepo,
  SqliteSessionRepo,
  SqliteUserRepo,
} from "./repo.sqlite.js";
import { seedIdentity } from "@jini-ai/user-management/server";
import { createTransactionalInMemoryIdentityRepos, NodeSessionTokens } from "@jini-ai/user-management/server";
import { createIdentityTransactions } from "@jini-ai/user-management/identity/repo";

/**
 * @file Shared identity wiring for the composition roots (`apps/website/src/server/runtime/composition/app.ts` /
 * `apps/website/src/server/runtime/composition/deps.ts`).
 *
 * Purpose:
 * Both composition roots need the identical identity slice of `RouteDeps`
 * (nine in-memory repos, the argon2id hasher, a bound `authorize()` closure,
 * and the seed-completion promise) — factored here once so the two stay
 * identical, mirroring how `server/seed.ts` is the one source of truth for
 * workspace/post/presentation seed data.
 *
 * Architectural role:
 * `createRouteDeps()` returns synchronously; identity seeding hashes a
 * password (async, argon2id), so seeding is kicked off here immediately and
 * its promise (`identityReady`) is handed back on `RouteDeps` rather than
 * awaited inline. Auth-adjacent middleware/routes await it before touching
 * identity repos — see `inbound/admin-http/dev-auth.ts`.
 */

import { DEFAULT_OWNER_PASSWORD } from "#src/platform/site-dir/index";
import { resolveFirstOwnerPassword } from "./first-owner-password.js";
import { grantablePermission } from "./permission-aliases.js";

/** The first-boot owner login `seedIdentity` creates when no owner exists yet. */
interface OwnerCredentials {
  readonly username: string;
  readonly password: string;
}

/** The public development owner login: what a server with no `TOVU_ADMIN_*` env seeds. */
export const DEFAULT_OWNER_CREDENTIALS: OwnerCredentials = Object.freeze({ username: "admin", password: DEFAULT_OWNER_PASSWORD });

/**
 * Maps a composition root's environment to the serving site's first-boot owner credentials.
 *
 * Pure: the caller passes the env it read (`process.env` at a real root). This module never reads
 * `process.env` itself — the 2026-10-08 production-password leak travelled through exactly such
 * an in-feature read, where any caller of the identity wiring silently inherited whatever owner
 * password happened to be in its process environment. Only composition roots (`deps.ts`,
 * `app.ts`, the backfill script) call this; init and tests inject credentials explicitly.
 *
 * These two env vars and their defaults are exactly what `seedIdentity` itself used to read before
 * the `@jini-ai/user-management` extraction, so first-boot behavior is unchanged.
 *
 * @complexity O(1).
 */
export function resolveOwnerCredentials(
  required: { env: Readonly<Record<string, string | undefined>> },
  _optional: Record<string, never> = {}
): OwnerCredentials {
  return {
    username: required.env.TOVU_ADMIN_USER ?? DEFAULT_OWNER_CREDENTIALS.username,
    password: required.env.TOVU_ADMIN_PASSWORD ?? DEFAULT_OWNER_CREDENTIALS.password,
  };
}

/** Fail fast: a missing owner credential must never silently fall back to a shared default.
 *  Shape only — value policy (an empty `TOVU_ADMIN_PASSWORD`, say) stays `seedIdentity`'s, as before. */
function assertOwnerCredentials(value: unknown): asserts value is OwnerCredentials {
  const candidate = value as Partial<OwnerCredentials> | undefined;
  if (typeof candidate?.username !== "string" || typeof candidate.password !== "string") {
    throw new TypeError("identity wiring requires ownerCredentials { username, password } from its composition root (see resolveOwnerCredentials)");
  }
}

/** The environment a composition root read its owner credentials from (see `ownerEnv` below). */
type OwnerEnv = Readonly<Record<string, string | undefined>>;

/**
 * The first owner's password, resolved ONLY when this boot is about to seed a new owner (G7-1).
 * With no `ownerEnv` (init, tests, desktop-style callers) the injected credentials stand unchanged.
 * With one, an existing owner keeps the injected value (never refused: an already set-up site may
 * leave `TOVU_ADMIN_PASSWORD` unset), while a new owner on a server site gets the operator's own
 * password or a fail-closed `FirstOwnerPasswordRequiredError`.
 */
async function resolveSeedPassword(
  { users, workspaceId, credentials, ownerEnv }: { users: IdentityRepos["users"]; workspaceId: UUID; credentials: OwnerCredentials; ownerEnv: OwnerEnv | undefined },
  _optional: Record<string, never> = {},
): Promise<string> {
  if (ownerEnv === undefined) return credentials.password;
  const existing = await users.findByUsername({ workspaceId, username: credentials.username.trim().toLowerCase() });
  return existing ? credentials.password : resolveFirstOwnerPassword({ env: ownerEnv });
}

/** The identity-owned slice of `RouteDeps` (see that file's fields of the same names). */
export interface IdentityRouteDepsSlice {
  /** Durable recovery is available only when bound to the identity SQL transaction. */
  recoveryCodes?: RecoveryCodeStore;
  /** Factor and pending proofs share the same identity transaction. */
  mfaStore?: MfaStore;
  /** Public passkey credentials use the same identity transaction. */
  passkeyStore?: PasskeyStore;
  /** Every route/tool writer shares these ports; see Jini user-management's transaction contract. */
  transactions: IdentityRepos["transactions"];
  tokens: import("@jini-ai/user-management").SessionTokenPort;
  principalRepo: IdentityRepos["principals"];
  userRepo: IdentityRepos["users"];
  sessionRepo: IdentityRepos["sessions"];
  roleRepo: IdentityRepos["roles"];
  policyRepo: IdentityRepos["policies"];
  policyPermissionRepo: IdentityRepos["policyPermissions"];
  rolePolicyRepo: IdentityRepos["rolePolicies"];
  principalRoleRepo: IdentityRepos["principalRoles"];
  principalPolicyRepo: IdentityRepos["principalPolicies"];
  passwordHasher: PasswordHasherPort;
  /**
   * SPEC-006 REQ-08 — the api-keys table's repo port and its own hashing seam. Both live in this
   * repo (`api-key-types.ts`), not in `@jini-ai/user-management`, which scopes API keys out; they ride
   * on this slice so both composition roots wire them the same way the other nine repos are wired.
   */
  apiKeyRepo: ApiKeyRepoPort;
  /** Separate from `passwordHasher` on purpose — see `api-key-secret.ts`'s header for the tuning
   *  argument (256-bit machine secret verified per request vs. a human password verified per login). */
  apiKeySecretHasher: ApiKeySecretHasherPort;
  /**
   * Delete-user plan v2 Slice 2 — `trashUser`'s Trash-bound remove callback. This slice is built
   * and shared by BOTH composition roots (`buildIdentityRouteDeps` below), but only the SQLite root
   * has a Trash to bind: it has no access to the `trash`/`trashRepo` instances those roots build
   * downstream of identity (identity wires first). So this defaults to `undefined`/`async () =>
   * false` here, and `server/runtime/composition/deps.ts` OVERRIDES both fields with real bound
   * values in its `RouteDeps` object literal, placed AFTER its own `...identity` spread (later keys
   * win). The in-memory root (`app.ts`) needs no override — `undefined`/`false` IS its correct,
   * intentional behavior (`trashUser` maps a missing `removeUser` to `UserDeleteUnsupportedError`,
   * 501, the same "unsupported outside SQLite" story the v1 `UserPurgePort`/`InMemoryUserPurge` told).
   */
  removeUser?: RemoveUserFn;
  /** See {@link IdentityRouteDepsSlice.removeUser}'s doc — same default-then-override story. */
  isInTrash: (required: { principalId: UUID }, optional?: Record<string, never>) => Promise<boolean>;
  identityReady: Promise<void>;
  authorize: AuthorizeFn;
  /**
   * SPEC-006 0.6.0 (REQ-11/REQ-15) — resolves to the seeded owner's principal id once first-boot
   * seeding completes. `admin-crud-service.ts`'s `disablePrincipal` awaits this to enforce "the
   * seeded owner is never disable-able" (a stronger rule than the INV-08 owner-count guard alone) —
   * mirrors `identityReady`'s exact fire-and-forget shape (kicked off here, awaited by the route
   * layer, never blocking `createRouteDeps()`'s synchronous return).
   */
  ownerPrincipalId: Promise<UUID>;
}
function createIdentityReady(seedResult: Promise<{ ownerPrincipalId: UUID }>, repos: IdentityRepos, required: Parameters<typeof buildIdentityRouteDeps>[0]['required']): Promise<void> {
  return seedResult
    .then(() => {
      // Both steps below are additive-only and idempotent (see their own headers) — "safe to run
      // on every boot" ASSUMES a writable connection. It is not: `migrateDeprecatedPermissionGrants`
      // and `applyBuiltinRoleGrants` only skip their `.save()` when they find nothing outstanding to
      // add, and calling `.save()` against a genuinely read-only SQLite handle (`better-sqlite3`'s
      // `readonly: true`, as `openContentDbReadOnly` uses) throws `SqliteError: attempt to write a
      // readonly database` rather than no-op'ing. A caller building identity deps over such a
      // connection — `admin-password backfill`'s dry-run path is the
      // one that exists today — must pass `reconcileGrantsOnBoot: false` so this whole step is
      // skipped outright, instead of depending on the workspace happening to have nothing left to
      // reconcile (true today only by chance, not by any guarantee).
      if (required.reconcileGrantsOnBoot === false) return undefined;

      return (
        migrateDeprecatedPermissionGrants({ transactions: repos.transactions,
          // ADR-PIPE-012 T013/T014: every registered {from, to} permission-migration pair (currently
          // navigation.manage -> admin.menus.* and integration.manage -> admin.integrations.manage)
          // fans out to any pre-existing policy still holding the deprecated string.
          migrations: required.permissionGrants.migrations.list({}),
          policyPermissions: repos.policyPermissions,
          policies: repos.policies,
          idGen: required.idGen,
          workspaceId: required.workspaceId,
        })
          // SPEC-047 REQ-9: the second boot-time grant path, and the one that covers what the fan-out
          // above structurally cannot. That fan-out is `from`-anchored, so it reaches a workspace only
          // when the anchor permission is already present there; a permission whose intended holder
          // holds no suitable anchor in THIS workspace reaches nobody, silently, and the gate refuses
          // its own intended role. `applyBuiltinRoleGrants` states the grant against the built-in role
          // instead and reconciles it here. Ordered AFTER the fan-out so a grant the fan-out would have
          // made is already in place and this step no-ops on it rather than racing it.
          .then(() =>
            applyBuiltinRoleGrants({
              grants: required.permissionGrants.roleGrants.list({}),
              roles: repos.roles,
              rolePolicies: repos.rolePolicies,
              policies: repos.policies,
              policyPermissions: repos.policyPermissions,
              idGen: required.idGen,
              workspaceId: required.workspaceId,
            })
          )
      );
    })
    .then(() => undefined);
}
function createIdentityAuthorize(repos: IdentityRepos): AuthorizeFn {
  return (params) =>
    authorizeCore({ deps: {
        principals: repos.principals,
        principalRoles: repos.principalRoles,
        rolePolicies: repos.rolePolicies,
        principalPolicies: repos.principalPolicies,
        policyPermissions: repos.policyPermissions,
      }, principalId: params.principalId, permission: grantablePermission({ permission: params.permission }), context: { workspaceId: params.workspaceId } }, { entityType: params.entityType, entityId: params.entityId });
}

/**
 * Shared build: kick off first-boot seeding over whichever `repos` the caller assembled, bind an
 * `authorize()` closure over the same repos, and return the `IdentityRouteDepsSlice` shape both
 * composition roots need. Factored out so the in-memory and SQLite constructors below stay
 * identical except for which repo instances they pass in.
 *
 * `required.permissionGrants` is the composition root's explicit grant registry
 * (`server/runtime/composition/app-permission-grants.ts`); the reconciliation below reads exactly
 * what it holds, so which grants a boot applies never depends on module import order.
 *
 * `required.reconcileGrantsOnBoot` (default `true`) gates the write-capable steps chained onto
 * `identityReady` below (`migrateDeprecatedPermissionGrants` + `applyBuiltinRoleGrants`) — see
 * their call site's own comment for why a caller holding a genuinely read-only connection MUST
 * pass `false` rather than relying on there being nothing left to reconcile.
 * A read-only host also supplies `readOnlyOwnerPrincipalId` from its verified owner SELECT:
 * that bypasses seeding entirely, including its repair paths and username-based lookup.
 */
function buildIdentityRouteDeps(
  { repos, apiKeyRepo, required }: {
    repos: IdentityRepos;
    apiKeyRepo: ApiKeyRepoPort;
    required: { workspaceId: UUID; clock: ClockPort | { nowIso(): string }; idGen: IdGeneratorPort; permissionGrants: PermissionGrantRegistry; reconcileGrantsOnBoot?: boolean; ownerCredentials: OwnerCredentials; readOnlyOwnerPrincipalId?: UUID; ownerEnv?: OwnerEnv };
  },
  _options = {},
): IdentityRouteDepsSlice {
  assertOwnerCredentials(required.ownerCredentials);
  const passwordHasher = new Argon2PasswordHasher({ loadBinding: loadArgon2Binding });
  const apiKeySecretHasher = new ScryptApiKeySecretHasher();
  const hostClock = required.clock;
  const clock: ClockPort = "nowMs" in hostClock ? hostClock : { nowMs: () => Date.parse(hostClock.nowIso()) };

  // Peer composition has already SELECTed the single owner. Never run seeding, even its
  // idempotent lookup path, against that connection: a missing username could trigger writes.
  if (required.readOnlyOwnerPrincipalId !== undefined && required.reconcileGrantsOnBoot !== false) {
    throw new TypeError("A read-only owner requires reconcileGrantsOnBoot: false");
  }
  const seedResult = required.readOnlyOwnerPrincipalId !== undefined
    ? Promise.resolve({ ownerPrincipalId: required.readOnlyOwnerPrincipalId })
    : resolveSeedPassword({ users: repos.users, workspaceId: required.workspaceId, credentials: required.ownerCredentials, ownerEnv: required.ownerEnv }).then((ownerPassword) => seedIdentity({ deps: { repos, hasher: passwordHasher, clock, idGen: required.idGen }, input: { workspaceId: required.workspaceId, // Supplied by the host, not the library. `@jini-ai/user-management` deliberately requires `ownerPassword`
      // with no default: a library fallback would mean every host that forgot to pass one shipped
      // the same owner credential. The env mapping (with its unchanged defaults) now lives in
      // `resolveOwnerCredentials`, called only by composition roots — see its doc.
      // Init supplies BOTH explicitly. Only this server's own first-boot seed retains the env
      // contract (including the host's secret); a new site cannot inherit that deployment credential.
      ownerUsername: required.ownerCredentials.username, ownerPassword } }));

  // SPEC-006 0.6.0: forked off `seedResult` (not a second seed call) so `disablePrincipal` can
  // await just the owner id without waiting on the permission-migration fan-out below.
  const ownerPrincipalId = seedResult.then((result) => result.ownerPrincipalId);
  // A failed seed already rejects `identityReady`, which boot awaits (one readable error). This fork is only
  // read later (`disablePrincipal`), so mark it handled; whoever does await it still sees the rejection.
  void Promise.allSettled([ownerPrincipalId]);

  const identityReady = createIdentityReady(seedResult, repos, required);

  const authorize: AuthorizeFn = createIdentityAuthorize(repos);

  return {
    transactions: repos.transactions,
    tokens: new NodeSessionTokens({}),
    principalRepo: repos.principals,
    userRepo: repos.users,
    sessionRepo: repos.sessions,
    roleRepo: repos.roles,
    policyRepo: repos.policies,
    policyPermissionRepo: repos.policyPermissions,
    rolePolicyRepo: repos.rolePolicies,
    principalRoleRepo: repos.principalRoles,
    principalPolicyRepo: repos.principalPolicies,
    passwordHasher,
    apiKeyRepo,
    apiKeySecretHasher,
    // See `IdentityRouteDepsSlice.removeUser`'s doc — `deps.ts` overrides both with real bound
    // values; the in-memory `app.ts` root keeps these as its correct, final behavior.
    removeUser: undefined,
    isInTrash: async () => false,
    identityReady,
    ownerPrincipalId,
    authorize,
  };
}

/**
 * Build the in-memory identity repos, kick off first-boot seeding, and bind an `authorize()`
 * closure over those same repos. Used by `apps/website/src/server/runtime/composition/app.ts`'s hermetic test/dev composition, where
 * per-test isolation (a fresh store per test) matters more than persistence.
 *
 * @complexity O(1) construction; `identityReady`'s underlying seed work is
 * itself O(1) (see `seedIdentity`'s doc).
 * @overallScore 100
 */
export function createInMemoryIdentityRouteDeps(required: {
  /** The first-boot owner login. Roots pass `resolveOwnerCredentials({ env: process.env })`. */
  ownerCredentials: OwnerCredentials;
  workspaceId: UUID;
  clock: ClockPort | { nowIso(): string };
  idGen: IdGeneratorPort;
  /** The composition root's explicit grant registry — see `buildIdentityRouteDeps`'s doc. */
  permissionGrants: PermissionGrantRegistry;
  /** See `buildIdentityRouteDeps`'s doc. `false` skips the boot-time grant/migration reconciliation
   *  fan-out; omit (default `true`) to keep today's behavior. The in-memory store never rejects a
   *  write, so no in-memory caller needs this — kept here only for signature parity with the
   *  SQLite constructor below. */
  reconcileGrantsOnBoot?: boolean;
    /** When given, a NEW owner on a server site must use the operator's own `TOVU_ADMIN_PASSWORD`
     *  (G7-1, `first-owner-password.ts`); omit to seed exactly `ownerCredentials`. */
    ownerEnv?: OwnerEnv;
}, _optional: Record<string, never> = {}): IdentityRouteDepsSlice {
  const repos = createTransactionalInMemoryIdentityRepos({ repos: {
    principals: new InMemoryPrincipalRepo({}),
    users: new InMemoryUserRepo({ assertVersionedWrite }),
    sessions: new InMemorySessionRepo({}),
    roles: new InMemoryRoleRepo({ assertVersionedWrite }),
    policies: new InMemoryPolicyRepo({ assertVersionedWrite }),
    policyPermissions: new InMemoryPolicyPermissionRepo({}),
    rolePolicies: new InMemoryRolePolicyRepo({}),
    principalRoles: new InMemoryPrincipalRoleRepo({}),
    principalPolicies: new InMemoryPrincipalPolicyRepo({}),
  } });
  return buildIdentityRouteDeps({ repos, apiKeyRepo: new InMemoryApiKeyRepo(), required });
}

/**
 * Build the SQLite-backed identity repos over the same `content.db` handle every other feature's
 * `repo.sqlite.ts` adapter uses, kick off first-boot seeding, and bind `authorize()` over those
 * repos. Used by `apps/website/src/server/runtime/composition/deps.ts`'s real composition root — this is what makes a login survive a
 * `tsx watch` restart: the owner principal/user/session rows persist in `content.db`, and
 * `seedIdentity`'s existing idempotency check (look up the owner username before minting a new
 * principal) means the SAME principal id is reused on every subsequent boot, so a persisted
 * session isn't orphaned by a freshly-minted, unrelated principal id.
 *
 * @overallScore 100
 */
export function createSqliteIdentityRouteDeps(
  required: {
    /** The first-boot owner login: explicit for init; the serving site's root passes
     *  `resolveOwnerCredentials({ env: process.env })` (its existing env contract). */
    ownerCredentials: OwnerCredentials;
    /** The content kernel supplied by the composition root. */
    db: ContentKernel;
    workspaceId: UUID;
    clock: ClockPort | { nowIso(): string };
    idGen: IdGeneratorPort;
    /** The composition root's explicit grant registry — see `buildIdentityRouteDeps`'s doc. */
    permissionGrants: PermissionGrantRegistry;
    /** See `buildIdentityRouteDeps`'s doc. Pass `false` when `db` is a genuinely read-only
     *  connection (e.g. `openContentDbReadOnly`) — otherwise an outstanding grant/migration attempts
     *  a real `.save()` against it and throws, instead of the intended no-op. Omit (default `true`)
     *  for a writable connection to keep today's behavior. */
    reconcileGrantsOnBoot?: boolean;
    /** Verified by the read-only host's single-owner SELECT. With reconciliation disabled,
     * bypasses ALL seed/repair paths; credentials are then shape-only and never used.
     * @example { reconcileGrantsOnBoot: false, readOnlyOwnerPrincipalId: ownerId }
     */
    readOnlyOwnerPrincipalId?: UUID;
    /** When given, a NEW owner on a server site must use the operator's own `TOVU_ADMIN_PASSWORD`
     *  (G7-1, `first-owner-password.ts`); omit to seed exactly `ownerCredentials`. */
    ownerEnv?: OwnerEnv;
  },
  { apiKeyRepo = new SqliteApiKeyRepo(required.db) }: {
    /** Peer hosts inject a refusal port instead of constructing a credential repository. */
    apiKeyRepo?: ApiKeyRepoPort;
  } = {},
): IdentityRouteDepsSlice & { recoveryCodes: RecoveryCodeStore } {
  const { db, ...seedRequired } = required;
  const repos: IdentityRepos = {
    transactions: createIdentityTransactions({ kernel: db }),
    principals: new SqlitePrincipalRepo(db),
    users: new SqliteUserRepo({ store: db, assertVersionedWrite }),
    sessions: new SqliteSessionRepo(db),
    roles: new SqliteRoleRepo({ store: db, assertVersionedWrite }),
    policies: new SqlitePolicyRepo({ store: db, assertVersionedWrite }),
    policyPermissions: new SqlitePolicyPermissionRepo(db),
    rolePolicies: new SqliteRolePolicyRepo(db),
    principalRoles: new SqlitePrincipalRoleRepo(db),
    principalPolicies: new SqlitePrincipalPolicyRepo(db),
  };
  return { ...buildIdentityRouteDeps({ repos, apiKeyRepo, required: seedRequired }), recoveryCodes: createRecoveryCodeStore({ kernel: db }, {}), mfaStore: createMfaStore({ kernel: db }, {}), passkeyStore: createPasskeyStore({ kernel: db }, {}) };
}
