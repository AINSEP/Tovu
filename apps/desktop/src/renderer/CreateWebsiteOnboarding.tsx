import { namePasteHandler } from '../contracts/site-name.js';
/**
 * The create-website onboarding flow: name the site, pick a database, submit.
 * Split out of `App.tsx` as its own module — the form's field state and
 * submission lifecycle live in `useCreateWebsiteForm`; everything here is layout
 * and markup on top of that hook's return value.
 */
import { useCreateWebsiteForm } from './use-create-website-form.hooks.js';
import { useNewSiteDir } from './use-new-site-dir.hooks.js';
import type { CreateSiteInput, DatabaseProviderKind } from '../contracts/project.js';


/** The ⓘ beside a heading: the explanation is a tooltip (Jini's TooltipLayer, mounted in main.tsx)
 *  and the button's accessible name, not a loose sentence under the heading (owner 2026-10-11). */
export function InfoTip({ text }: { text: string }) {
  return <button type="button" className="info-tip jini-tooltip" aria-label={text} data-tooltip={text} />;
}

function DatabaseOption({
  value,
  selected,
  onSelect,
  title,
  hint,
  unavailable = false,
}: {
  value: DatabaseProviderKind;
  selected: boolean;
  onSelect: (value: DatabaseProviderKind) => void;
  title: string;
  hint: string;
  /** This app cannot provision this provider, so the option is shown and cannot be chosen — see
   *  `DatabasePicker`'s own comment on why it is shown at all rather than removed. */
  unavailable?: boolean;
}) {
  return (
    <label className={`database-option ${selected ? 'is-selected' : ''} ${unavailable ? 'is-unavailable' : ''}`}>
      {/* `disabled`, not just the class: a control that only LOOKS disabled is still reachable by
          keyboard and still selectable, which is the whole failure being fixed. */}
      <input
        type="radio"
        name="database"
        value={value}
        checked={selected}
        disabled={unavailable}
        onChange={() => { if (!unavailable) onSelect(value); }}
      />
      <span className="database-option__radio" aria-hidden="true" />
      <span>
        <span className="database-option__title">
          <strong>{title}</strong>
          {unavailable && <span className="database-option__soon">Soon</span>}
        </span>
        <small>{hint}</small>
      </span>
    </label>
  );
}

/** Only SQLite is provisioned today; the other choices retain their disabled roadmap copy. */
function DatabasePicker({ database, onSelect }: {
  database: DatabaseProviderKind; onSelect: (value: DatabaseProviderKind) => void;
}, _options = {}) {
  return <fieldset className="database-picker">
    <DatabaseOption value="sqlite" selected={database === 'sqlite'} onSelect={onSelect} title="SQLite" hint="Default · created inside this Tovu workspace" />
    <DatabaseOption value="supabase" selected={database === 'supabase'} onSelect={onSelect} title="Supabase" hint="Not available in this app yet · needs a hosted-database provisioner" unavailable />
    <DatabaseOption value="custom" selected={database === 'custom'} onSelect={onSelect} title="Custom DB Provider" hint="Not available in this app yet · needs a hosted-database provisioner" unavailable />
  </fieldset>;
}

/** Hooks are injected as functions so form and destination state stay independently testable. */
export function CreateWebsiteOnboarding({
  onBack,
  onCreate,
  useForm = useCreateWebsiteForm,
  useDestination = useNewSiteDir,
  useWebsiteOnboardingStateHook = useWebsiteOnboardingState,
}: {
  onBack: () => void;
  onCreate: (input: CreateSiteInput) => Promise<void>;
  useForm?: typeof useCreateWebsiteForm;
  /** Destination hook injection follows the form hook seam. */
  useDestination?: typeof useNewSiteDir;
  /** The form's composed view-state hook, injectable like `useForm`. */
  useWebsiteOnboardingStateHook?: typeof useWebsiteOnboardingState;
}) {
  const { name, setName, database, setDatabase, nameError, canCreate, isSubmitting, formError,
    handleSubmit, destinationHint, showErrorFooter,
  } = useWebsiteOnboardingStateHook({ useForm, onCreate, useDestination });

  return (
    <section className="onboarding" aria-labelledby="create-website-title">
      <div className="onboarding__intro">
        <button type="button" className="back-link" onClick={onBack}>← All websites</button>
        <p className="onboarding__eyebrow">New Tovu instance</p>
        <div className="onboarding__heading">
          <h2 id="create-website-title">Set up your website</h2>
          <InfoTip text="Each website gets an isolated directory, database, port, and Tovu release." />
        </div>
      </div>

      <form className="onboarding__form" onSubmit={handleSubmit}>
        <section className="onboarding-card">
          {renderWebsiteDetails({ name, nameError, setName, destinationHint })}

          {renderWebsiteDatabase({ database, setDatabase })}

          {renderWebsiteOnboardingActions({ showErrorFooter, formError, onBack, canCreate, isSubmitting })}
        </section>
      </form>
    </section>
  );
}

function renderWebsiteOnboardingActions(
  { showErrorFooter, formError, onBack, canCreate, isSubmitting }:
    Pick<ReturnType<typeof useWebsiteOnboardingState>, "showErrorFooter" | "formError" | "canCreate" | "isSubmitting"> &
    Pick<Parameters<typeof CreateWebsiteOnboarding>[0], "onBack">
) {
  return (
    <div className="onboarding__actions">
      {showErrorFooter && (
        <footer>
          <p className="onboarding__error" role="alert">{formError}</p>
        </footer>
      )}
      <div>
        <button type="button" className="button button--quiet" onClick={onBack}>Cancel</button>
        <button type="submit" className="button button--primary" disabled={!canCreate || isSubmitting}>
          {isSubmitting ? 'Creating…' : 'Create local instance'}
        </button>
      </div>
    </div>
  );
}

function useWebsiteOnboardingState({ useForm, onCreate, useDestination }:
  Pick<Parameters<typeof CreateWebsiteOnboarding>[0], "onCreate"> &
  { useForm: typeof useCreateWebsiteForm; useDestination: typeof useNewSiteDir }, _options = {}
) {
  const form = useForm({ onCreate });
  const destinationHint = useDestination({ name: form.name });
  return { ...form, destinationHint, showErrorFooter: Boolean(form.formError) };
}

function renderWebsiteDatabase({ database, setDatabase }:
  Pick<ReturnType<typeof useCreateWebsiteForm>, "database" | "setDatabase">, _options = {}
) {
  return (
    <div className="onboarding-section">
      <div className="onboarding-card__head onboarding__heading">
        <h3>Database</h3>
        <InfoTip text="SQLite is the zero-configuration default. Bring a hosted vendor when you need one." />
      </div>
      <DatabasePicker database={database} onSelect={setDatabase} />
    </div>
  );
}

function renderWebsiteDetails(
  { name, nameError, setName, destinationHint }:
    Pick<ReturnType<typeof useCreateWebsiteForm>, "name" | "nameError" | "setName"> &
    { destinationHint: ReturnType<typeof useNewSiteDir> }
) {
  return (
    <div className="onboarding-section">
      <div className="onboarding-card__head">
        <div className="onboarding__heading">
          <h3>Website details</h3>
          <InfoTip text="Name the isolated workspace for this Tovu instance." />
        </div>
      </div>

      <label className="create-field">
        <span className="create-field__label">Website name</span>
        <input
          autoFocus
          value={name}
          maxLength={200}
          aria-invalid={Boolean(nameError)}
          onChange={(event) => setName(event.target.value)}
          onPaste={namePasteHandler({ setName })}
          placeholder="e.g. Corner Bakery"
        />
        <span className="create-field__hint">
          {destinationHint}
        </span>
        {nameError && <span className="onboarding__error" role="alert">{nameError}</span>}
      </label>
    </div>
  );
}
