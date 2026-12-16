import { adminRouteMountOptions, adminRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";
import { presentationGetRoute, type PresentationResponseFields } from "@jini-ai/cms/admin-http/routes/presentation/get";
import { themeRescanRoute } from "@jini-ai/cms/admin-http/routes/presentation/rescan-themes";
import { presentationPatchRoute, type PresentationPatchResponseFields } from "@jini-ai/cms/admin-http/routes/presentation/patch";
import { requestThemePreviewRefresh } from "@jini-ai/cms/themes/preview/refresh";
import { setActiveTheme } from "#src/features/presentation/index";
import { isReservedThemePreviewPath } from "#src/features/theme/preview-policy";
import { isPackageShippedTheme } from "@jini-ai/cms/themes/files/original-source";
import { applicableThemeTemplates } from "@jini-ai/cms/themes/template-applicability";
import type { HeadlessThemeSummary } from "@jini-ai/core/contracts/headless/contracts";
import { duplicateThemeIds, findStoredTheme, rescanThemes, ThemeStylingRequiredError, validThemeIds, writableThemeIds } from "#src/features/theme/index";
import { themeCardPreviewUrl } from "#src/features/theme/theme-preview-image";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { toAdminPresentationResponse } from "@jini-ai/cms/admin-http/http/presentation";
import type { ContentRouteDeps, ContentRouteRegistrar } from "./content.js";
import { registerAdminThemePreviewRoute } from "#src/server/inbound/admin-http/routes/themes/preview";
import { themePreviewServiceForHost } from "#src/server/runtime/lifecycle/site-preview-host";

/**
 * @file The `presentation` admin registrars (RT-K1-adm-presentation-1).
 *
 * GET presentation and POST themes/rescan are Jini route specs
 * (`@jini-ai/cms/admin-http/routes/presentation/*`) mounted behind the admin ports. `ContentRouteDeps`
 * is read only here: each mount builds that route's own small deps object, binding the host's theme
 * discovery, preview host and presentation DTO as functions that read `deps` per request (a rescan
 * refills `deps.themes` in place, and tests reassign fields after registration).
 *
 * PATCH presentation answers an unexpected failure through `adminFailureResponse` with only its
 * operation, so its 500 copy is the operation-derived "The presentation setting operation could not
 * be completed." — not `sendAdminFailure`'s method/route copy ("…could not be saved."). Its mount
 * keeps that with `failureCopy: "operation"`.
 */

/** The card list's tier/apiVersion are copied verbatim from `DiscoveredTheme.manifest`, whose
 *  `ThemeTier` the wire's `HeadlessThemeTier` mirrors in lockstep; the spec only sees them as strings. */
function presentationResponse(fields: PresentationResponseFields | PresentationPatchResponseFields, _optional: Record<string, never> = {}) {
  return toAdminPresentationResponse({ ...fields, availableThemes: fields.availableThemes as HeadlessThemeSummary[] });
}

/** The GET's host collaborators, each bound to this request's `deps`. */
function presentationGetDeps({ deps }: { deps: ContentRouteDeps }, _optional: Record<string, never> = {}) {
  return {
    ...adminRoutePortDeps({ deps }),
    presentationRepo: deps.presentationRepo,
    themes: () => deps.themes,
    catalogThemeIds: () => validThemeIds({ themes: deps.themes }),
    findStoredTheme: ({ id }: { id: string }) => findStoredTheme({ themes: deps.themes, id }),
    isPackageShippedTheme: ({ manifest }: { manifest: { id: string; tier: string } }) => isPackageShippedTheme({ manifest, packageThemesRoot: deps.packageThemesDir }),
    // Captures of each theme's own render where this site can take them (see `routes/themes/preview.ts`).
    previewCapturesEnabled: () => deps.siteBinding !== undefined && themePreviewServiceForHost({ binding: deps.siteBinding }) !== undefined,
    themeCardPreviewUrl: ({ theme, capturesEnabled }: { theme: { dir: string; id: string; tier: string }; capturesEnabled: boolean }) =>
      themeCardPreviewUrl({ theme, workspaceId: deps.workspaceId }, { capturesEnabled }),
    toPresentationResponse: presentationResponse,
    applicableThemeTemplates,
  };
}

/**
 * GET presentation settings (active theme + available themes), gated by `theme.set`.
 * The image route behind every card URL this listing hands out is registered first, with it, so the
 * two cannot be mounted apart (and the route table keeps its order).
 */
export const registerAdminPresentationGetRoute: ContentRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  registerAdminThemePreviewRoute({ errors, app, deps });
  mountAdminJsonRoute({ errors, app, spec: presentationGetRoute, deps: presentationGetDeps({ deps }) }, adminRouteMountOptions({ operation: "routes/presentation/get", authorization: "direct" }));
};

/** POST themes/rescan — re-runs discovery against the same themes root the host discovered from. */
export const registerAdminThemeRescanRoute: ContentRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const rescanDeps = {
    ...adminRoutePortDeps({ deps }),
    rescanThemes: () => rescanThemes({ themes: deps.themes, dir: deps.themesDir }),
    catalogThemeIds: () => validThemeIds({ themes: deps.themes }),
    duplicateThemeIds: () => duplicateThemeIds({ themes: deps.themes }),
  };
  mountAdminJsonRoute({ errors, app, spec: themeRescanRoute, deps: rescanDeps }, adminRouteMountOptions({ operation: "routes/presentation/rescan-themes", authorization: "direct" }));
};

/** The PATCH's host collaborators, each bound to this request's `deps` (tests reassign fields). */
function presentationPatchDeps({ deps }: { deps: ContentRouteDeps }, _optional: Record<string, never> = {}) {
  return {
    ...adminRoutePortDeps({ deps }),
    // The readiness refusal is the host's own typed error, so the host answers it at the HTTP
    // boundary with that error's sentence. The Jini route also asks `isThemeStylingRequired` below
    // (it walks wrapped causes), but the message must survive even a mapper that only knows the
    // boolean: a generic "Choose a valid theme…" reply would lose what the operator has to do.
    setActiveTheme: async ({ activeThemeId, actorId }: { activeThemeId: string; actorId: string }) => {
      try {
        return await setActiveTheme({
          deps: {
            repo: deps.presentationRepo, tracker: deps.tracker, clock: deps.clock,
            availableThemeIds: writableThemeIds(deps, { requestedThemeId: activeThemeId }),
          },
          input: { workspaceId: deps.workspaceId, activeThemeId },
        }, { actorId, source: "admin" });
      } catch (err) {
        if (err instanceof ThemeStylingRequiredError) rejectRoute({ status: 400, error: err.message });
        throw err;
      }
    },
    isThemeStylingRequired: ({ err }: { err: unknown }) => err instanceof ThemeStylingRequiredError,
    themes: () => deps.themes,
    catalogThemeIds: () => validThemeIds({ themes: deps.themes }),
    findStoredTheme: ({ id }: { id: string }) => findStoredTheme({ themes: deps.themes, id }),
    requestThemePreviewRefresh: () => { requestThemePreviewRefresh({ themesDir: deps.themesDir, isReservedPath: isReservedThemePreviewPath }); },
    toPresentationResponse: presentationResponse,
  };
}

/** PATCH the active theme, gated by `theme.set` (`authorizeDirectOrRespond`, so `"direct"`). */
export const registerAdminPresentationPatchRoute: ContentRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute(
    { errors, app, spec: presentationPatchRoute, deps: presentationPatchDeps({ deps }) },
    // No `code`: the hand-written route called `adminFailureResponse` with its operation only.
    { authorization: "direct", failure: { operation: "routes/presentation/patch-active-theme" }, failureCopy: "operation" },
  );
};
