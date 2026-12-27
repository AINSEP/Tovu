import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";

import type { ClockDeps, MediaDeps, RouteDeps } from "#src/server/routes/types";

/**
 * @file Narrow media admin composition contract (ADR-046/SPEC-034).
 *
 * Composes `MediaDeps` and `ClockDeps`, with only the required identity/removal fields
 * picked separately. Both composition roots satisfy this shape. See `MediaDeps` in
 * `server/routes/types.ts` for the group boundary.
 */
export type MediaRouteDeps = Pick<RouteDeps, "workspaceId" | "authorize" | "removeMedia" | "forgetRemovedMedia"> &
  Pick<RouteDeps, "tracker"> &
  ClockDeps &
  MediaDeps;

export type MediaRouteRegistrar = (required: { errors: RouteErrorPorts; app: Express; deps: MediaRouteDeps }, optional?: Record<string, never>) => void;

/**
 * Dependencies for the public rendition and original-video routes. Direct media requests need
 * the same member-access checks as the content that references the asset. Otherwise a direct
 * media URL could still serve an asset after its members-only page becomes unavailable.
 *
 * The public media binding checks references using the published post repository and the media
 * access evidence port. The route adapter can also supply widget references from the entry
 * repository. The member repositories let the binding resolve the requesting member's access.
 * Keeping these ports here keeps the admin-only media route contract focused on asset operations.
 */
export type MediaRenditionRouteDeps = MediaRouteDeps &
  Pick<RouteDeps, "postRepo" | "mediaAccessEvidence" | "memberSessionRepo" | "memberSubscriptionRepo" | "memberTierRepo"> &
  Partial<Pick<RouteDeps, "entryRepo">>;

export type MediaRenditionRouteRegistrar = (required: { app: Express; deps: MediaRenditionRouteDeps }, optional?: Record<string, never>) => void;

/**
 * Slice for the two media-PROVIDER-credential routes (`get-providers.ts`/`put-providers.ts`).
 *
 * Kept separate from `MediaRouteDeps` above rather than widening it: those 7 routes move asset
 * bytes and need the blob/rendition/transform ports, while these 2 store vendor API keys and need
 * the sealer/keyring instead. Neither set reads the other's fields, and a single union would make
 * every asset route look like it depends on the secret store.
 *
 * The sealer and keyring are ADR-058's instances, reused rather than re-derived — `SecretSealerPort`
 * is a generic seal/open primitive and does not need a second domain-separation boundary per table,
 * the same reasoning `adminExecutionCredentials` already relies on.
 */
export type MediaProviderRouteDeps = Pick<
  RouteDeps,
  | "workspaceId"
  | "authorize"
  | "clock"
  | "idGen"
  | "mediaProviderCredentialRepo"
  | "mediaProviderRegistry"
  | "siteAssistantSecretSealer"
  | "siteAssistantSecretKeyring"
>;

export type MediaProviderRouteRegistrar = (required: { errors: RouteErrorPorts; app: Express; deps: MediaProviderRouteDeps }, optional?: Record<string, never>) => void;
