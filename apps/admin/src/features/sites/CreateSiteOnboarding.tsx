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
 * The create-a-site form lives in the New site tab so the surrounding tabs stay available
 * during creation. Cancel and success return to All sites. The confirmation belongs where the
 * new card is, since a notice on this form would only be visible on a later visit.
 *
 * The create request provisions the built-in database and takes no database dialect. The
 * guarantee is structural because no enabled control can select one. Connecting services
 * happens after setup.
 *
 * Chat history lives in a separate database so a whole-file restore or duplicate of the
 * content database can never carry or erase conversation history. Form guards and name changes
 * use the same controller so input changes also clear the prior confirmation.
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

/** A sibling label ties the database name to the radio and leaves the status and help text separate. */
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

/** The status and help text explain why the two hosted options cannot be chosen. */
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

export function CreateSiteOnboarding({ controller, onCancel }: CreateSiteOnboardingProps, _optional = {}) {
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
