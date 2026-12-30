import { useSiteOwnerSetupChat } from "./hooks/site-owner-setup-chat.hooks";
import { agentHandle } from "@jini-ai/core/agent-handles";
import { SecretInput } from "@jini-ai/admin/shell/components/SecretInput/SecretInput";
import { InfoTip } from "@jini-ai/ui/admin-widgets";

import {
  resolveCreateInputDisabled,
  resolveCreateSubmitDisabled,
  resolveSiteDatabaseCards,
} from "./Sites.hooks";
import type { useWiredSites } from "./hooks/use-sites.hooks";

import { type Translate } from '@jini-ai/core/text';
/**
 * @file The create-a-site form — the body of the **"New site" tab**, not a page of its own.
 *
 * The create-a-site form lives in the New site tab so the surrounding tabs stay available
 * during creation. Cancel and success return to All sites. The confirmation belongs where the
 * new card is, since a notice on this form would only be visible on a later visit.
 *
 * The create request provisions the built-in database and takes no database dialect. The
 * guarantee is structural because no enabled control can select one. Connecting services
 * happens after setup.
 *
 * Its CONTENT was ported from Tovu Runner's `CreateWebsiteOnboarding.tsx` and the owner kept it.
 * Its PLACEMENT was not hers and is now corrected: the port also moved creation onto a full-page
 * `?tab=new` screen reached from a header button, which deleted the tab bar she had asked for in
 * words, twice. See `Sites.tsx`'s header for the full sequence and the rule it produced. What
 * changed here is the frame — no back link, no page-title swap, Cancel returns to the first tab —
 * and nothing inside the card.
 *
 * ## What was ported, and what was rebuilt
 *
 * PORTED — the shape and the words: one sectioned card running "Site details" -> "Database" ->
 * actions, with Cancel beside the submit. The three database options keep Runner's own titles and
 * hint wording ("Default · …", "Hosted · …", "Any vendor · add its
 * endpoint and credential") so the two products read as one family. No vendor fields are
 * disclosed now (they once disclosed only under their selected radio, owner, 2026-10-08).
 *
 * REBUILT — everything below the markup. Runner's version is backed by `useCreateWebsiteForm`, with
 * `database` state, `supabaseUrl`/`customProvider`/`customConnection` state, two credential refs,
 * and a `computeCanCreate` that varies by branch. None of that is ported, because Tovu's create
 * call takes a name and an optional admin password, and this feature already owns its controller
 * (`use-sites.hooks.ts`). Runner's CSS is not ported either — the classes here are Tovu admin's own
 * tokens, per the dispatch.
 *
 * ## Why Runner can offer three backends and this screen cannot
 *
 * **Site creation is SQLite and only SQLite, and porting Runner's pixels must not port a promise
 * this backend cannot keep.** Verified against the code, not assumed: `initSite`
 * (`apps/website/src/platform/site-dir/init-site.ts`) calls
 * `openContentDb(path.join(target, "content.db"), seed)` — hardcoded, with no dialect anywhere in
 * its input shape; the create route (`server/inbound/admin-http/routes/system/sites.ts`) reads
 * a name (`parseCreateSiteName`) and optional agent-plugin tokens, with no database-provider input;
 * and `schema.postgres.ts`, though a real generated Postgres schema, is reachable only from
 * drift/parity tests. Supabase's Agent Plugin connects app data for the assistant, which is a
 * different feature from provisioning the site's content database.
 *
 * At the original port, Runner rendered all three live because its create screen provisioned
 * nothing — its footer said as much. It carried a `blocked` project status for this case, commented
 * in its own source: *"A blocked project is waiting on database-provider support Tovu does not
 * have, so the only honest affordance is none — starting it would fail every time."* Tovu's button
 * really does create a site. So the same principle Runner states there is applied one step earlier
 * here: the affordance is shown, and it is not live.
 *
 * The guarantee is structural rather than cosmetic. Every radio renders disabled with SQLite
 * checked, so no selection can be made, DOM-forced or otherwise, that reaches the submit. The submit
 * handler still calls `createSite()` — a zero-argument function with nowhere to put a dialect.
 * "Chose Supabase, silently received SQLite" has no production code path to travel down, which
 * is the standard the rest of this screen is already held to — see `Sites.tsx`'s header.
 *
 * ## Optional service tokens (2026-09-29; inline disclosure 2026-10-08; since removed)
 *
 * Supabase still cannot be the site's CONTENT database, and its database card still says so. What
 * works is connecting the Supabase Agent Plugin, so the assistant can make and manage a Supabase
 * database for the site's app data. This form once offered that token under a selected Supabase
 * radio; it no longer does, so connecting happens after setup, from chat.
 * Empty meant skip; the site was created as before and the assistant could connect it later from chat.
 * There is no standalone section. Production's unavailable hosted radios keep their fields hidden,
 * matching desktop's availability policy without inventing a hosted content provisioner.
 *
 * ## Chat data
 *
 * "Chats always use SQLite" is literally true and deliberate rather than a simplification: chat
 * history lives in a separate `chat.db` sidecar (`platform/db/sqlite/chat-db.ts`), specifically so
 * a whole-file restore or duplicate of `content.db` can never carry — or erase — conversation
 * history.
 *
 * ## Guards
 *
 * All three create-form guards survive this move as they survived the last one, each with its own
 * test: the name field disables while a create is in flight or switching is off ({@link
 * resolveCreateInputDisabled}), the submit button keeps its four-condition guard ({@link
 * resolveCreateSubmitDisabled}), and every edit still routes through the controller's own
 * `setCreateName` rather than a local copy — which is also what clears the confirmation line.
 *
 * ## Where the "Created." line went
 *
 * To `AllSitesTab`. A successful create now returns to the "All sites" tab (the owner's own
 * requirement: *"That should go back to the first tab, and then we should see the new website
 * created there"*), so a confirmation rendered in this footer could only ever be seen in the state
 * where it is STALE — an operator coming back to this tab after a create, with the field already
 * cleared. The confirmation belongs where the new card is.
 *
 * ## Removed controls, and why they were built the way they were
 *
 * The removed `useDatabase` prop: Hook injection follows desktop's form seam; production retains its
 * SQLite-only capabilities. The vendor fields Runner shows under its "Custom" option were rendered with every
 * control `readOnly`, so the shape of the eventual flow is visible when selected without collecting
 * a credential this product has nowhere to put. (Supabase's inert URL/key fields were removed on
 * 2026-09-29: the working way to bring Supabase was the token field under its selected radio.)
 * Read-only inputs can receive disclosure focus without collecting a credential this backend
 * cannot use. One optional service's token field: the token is typed into a password input and
 * sent only with the create request. Its input used `new-password`, not `off` — see
 * `security/AccessTokensTab.tsx`'s token input.
 */
export interface CreateSiteOnboardingProps {
  controller: Pick<
    ReturnType<typeof useWiredSites>,
    "createName" | "setCreateName" | "createNameError" | "createSite" | "creating" | "switchingEnabled" | "t" | "adminPassword" | "setAdminPassword" | "shownStarterPassword"
  >;
  /** Back to the "All sites" tab, creating nothing. Supplied by `Sites.tsx` so this form owns no
   *  routing of its own — same seam Runner's own `onBack` is. */
  onCancel: () => void;
}

/**
 * One database option. A sibling label ties the database name to the radio and leaves the status
 * and help text separate.
 *
 * A `<div>` with sibling `<label htmlFor>`s rather than Runner's wrapping `<label>`: the two vendor
 * options each carried their own labelled controls, and a `<label>` nested inside another `<label>`
 * is invalid HTML whose accessible-name resolution is genuinely ambiguous. SQLite is built the same
 * way for symmetry.
 *
 * `available` decides both the radio's checked state and the status pill, from one source — so a
 * card cannot render as choosable while being refused, or vice versa.
 */
function DatabaseOption({ option }: { option: ReturnType<typeof resolveSiteDatabaseCards>[number] }) {
  return (
    <div className={option.className}>
      <input
        type="radio"
        id={option.inputId}
        name="site-db"
        value={option.id}
        checked={option.selected}
        disabled
      />
      <span className="site-db-option-text">
        <span className="site-db-option-head">
          <label className="site-db-option-name" htmlFor={option.inputId}>
            {option.title}
          </label>
          <span className={option.statusClassName}>
            {option.statusLabel}
          </span>
        </span>
        <span className="site-db-option-note">{option.hint}</span>
      </span>
    </div>
  );
}

/** The "Database" section. Runner's own section blurb, plus the one sentence Runner has no need for
 *  — the reason two of its three options are inert here. The status and help text explain why the
 *  two hosted options cannot be chosen. */
function DatabaseSection({ t }: { t: Translate }) {
  return (
    <fieldset className="onboarding-section site-db-fieldset">
      <legend className="onboarding-section-title">{t("Database")}</legend>
      <div className="onboarding-section-head">
        <p className="onboarding-section-lead">{t("SQLite is the zero-configuration default. Bring a hosted vendor when you need one.")}</p>
      </div>
      <div
        className="site-db-options"
        {...agentHandle({ handle: "sites-create-database" }, {
          role: "region",
          label: "Which database backs the new site — SQLite is the available database",
        })}
      >
        {resolveSiteDatabaseCards({ t }).map((option) => (
          <DatabaseOption key={option.id} option={option} />
        ))}
      </div>
      <p className="field-hint">{t("Tovu creates every site's content database as SQLite today, so the other two can't be chosen yet. Chats always use SQLite, in a separate chat.db — restoring content never touches conversation history.")}</p>
    </fieldset>
  );
}

/** The "Site details" section — Runner's "Website details", named for what this product calls the
 *  thing. The hint is Runner's ("This becomes the isolated local workspace folder") rewritten for
 *  the fact that in Tovu the name IS the folder, not a slug derived from one. */
function DetailsSection({ controller }: { controller: CreateSiteOnboardingProps["controller"] }) {
  const { createName, setCreateName, createNameError, creating, switchingEnabled, t } = controller;
  return (
    <div className="onboarding-section">
      <div className="onboarding-section-head">
        <h3 className="onboarding-section-title">{t("Site details")}</h3>
        <p className="onboarding-section-lead">{t("Name the isolated workspace folder for this site.")}</p>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="site-name">
          {t("Folder name")}
        </label>
        <input
          id="site-name"
          name="name"
          className="site-name-input"
          value={createName}
          disabled={resolveCreateInputDisabled({ creating, switchingEnabled })}
          placeholder="my-second-site"
          autoComplete="off"
          onChange={(e) => setCreateName(e.target.value)}
          {...agentHandle({ handle: "sites-create-name" }, { role: "field", label: "New site folder name" })}
        />
        {createNameError ? (
          <p className="field-error">{createNameError}</p>
        ) : (
          <p className="field-hint">{t("Lowercase letters, digits, and dashes. This becomes the folder under sites/.")}</p>
        )}
      </div>
    </div>
  );
}

/** The card's footer: the restart truth, then Cancel and the submit — Runner's own `onboarding__
 *  actions` shape, where a sentence about what will actually happen sits beside the buttons.
 *  Creating never switches the running server, and this is the moment an operator would otherwise
 *  assume it did. */
function OnboardingActions({ controller, onCancel }: CreateSiteOnboardingProps, _optional = {}) {
  const { createName, createNameError, creating, switchingEnabled, t } = controller;
  return (
    <footer className="onboarding-actions">
      <p className="onboarding-actions-note">{t("Creating a site never switches this server onto it. Activate it from All sites, then restart.")}</p>
      <div className="onboarding-actions-buttons">
        <button type="button" className="btn-secondary" onClick={onCancel} {...agentHandle({ handle: "sites-create-cancel" }, { role: "button", label: "Go back to the site list without creating anything" })}>
          {t("Cancel")}
        </button>
        <button
          type="submit"
          disabled={resolveCreateSubmitDisabled({ creating, switchingEnabled, createNameError, createName })}
          {...agentHandle({ handle: "sites-create-submit" }, { role: "button", label: "Create the site folder" })}
        >
          {creating ? t("Creating…") : t("Create site")}
        </button>
      </div>
    </footer>
  );
}

function AdminLoginSection({ controller }: Pick<CreateSiteOnboardingProps, "controller">, _optional = {}) {
  return (
    <div className="onboarding-section">
      <p className="field-hint site-admin-login-hint">
        {/* Shown while the field below is blank (owner, 2026-10-22): the value comes from the
            sites listing, never from this bundle — see `default-credential-exposure.ts`. */}
        {controller.shownStarterPassword ? (
          <>
            {controller.t("Starter login:")} <strong>admin</strong> / <strong className="site-admin-starter-password" data-agent-private="">{controller.shownStarterPassword}</strong>.{" "}
            {controller.t("Change it under Users before you deploy.")}
          </>
        ) : null}
        <InfoTip
          label={controller.t("This is a starter password for this site only. Change it after your first sign-in under Users → admin, or set a different one below.")}
          triggerLabel={controller.t("About the default admin login")}
          agentHandle="sites-create-admin-login-info"
        />
      </p>
      <div className="field">
        <label className="field-label" htmlFor="site-admin-password">{controller.t("Set a different admin password")}</label>
        <SecretInput
          label={controller.t("Set a different admin password")}
          id="site-admin-password"
          value={controller.adminPassword}
          minLength={1}
          maxLength={512}
          autoComplete="new-password"
          disabled={resolveCreateInputDisabled(controller)}
          onChange={(e) => controller.setAdminPassword(e.target.value)}
          {...agentHandle({ handle: "sites-create-admin-password" }, { role: "field", label: "Optional admin password for the new site" })}
          toggleAttrs={agentHandle({ handle: "sites-create-admin-password-reveal" }, { role: "button", label: "Show or hide the new site's admin password" })}
        />
      </div>
    </div>
  );
}

export function CreateSiteOnboarding({ controller, onCancel, useSiteOwnerSetupChatHook = useSiteOwnerSetupChat }: CreateSiteOnboardingProps & {
  useSiteOwnerSetupChatHook?: typeof useSiteOwnerSetupChat;
}, _optional = {}) {
  useSiteOwnerSetupChatHook({ controller });
  return (
    <form
      className="onboarding"
      {...agentHandle({ handle: "sites-create-form" }, { role: "form", label: "Create a new site folder under sites/" })}
      onSubmit={(e) => {
        e.preventDefault();
        controller.createSite();
      }}
    >
      <div className="onboarding-card">
        <DetailsSection controller={controller} />
        <AdminLoginSection controller={controller} />
        <DatabaseSection t={controller.t} />
        <OnboardingActions controller={controller} onCancel={onCancel} />
      </div>
    </form>
  );
}
