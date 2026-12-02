/**
 * @file The create-website onboarding form: its pure rules (readiness and the create input) and
 * the hook that holds its fields. Split out of `App.hooks.ts` (which still re-exports all of it)
 * with no behaviour change.
 */
import { useRef, useState, type Dispatch, type FormEvent, type RefObject, type SetStateAction } from 'react';
import { SITE_NAME_ERROR, siteNameError } from '../contracts/site-name.js';
import { humanSiteError } from './site-shell-policy.js';
import type { CreateSiteInput, DatabaseProviderKind } from '../contracts/project.js';

function refValue({ ref }: { ref: RefObject<HTMLInputElement | null> }, _options = {}): string {
  return ref.current?.value ?? '';
}

/** Pure — no React/DOM dependency, so this is unit-testable on its own. */
export function computeCanCreate(input: {
  name: string;
  database: DatabaseProviderKind;
  supabaseReady: boolean;
  customReady: boolean;
}, _options: Record<string, never> = {}): boolean {
  // Keep combining marks: several scripts use them for vowels. Main plans the actual folder.
  if (!/[\p{L}\p{N}\p{M}]/u.test(input.name)) return false;
  if (input.database === 'sqlite') return true;
  return input.database === 'supabase' ? input.supabaseReady : input.customReady;
}

/** Pure — takes every value it needs as an explicit argument rather than closing over component
 *  state, so the submit handler that calls it stays a thin orchestrator. */
export function buildCreateProjectInput(input: {
  displayName: string;
  database: DatabaseProviderKind;
  customProviderLabel: string;
  supabaseUrl: string;
  customConnection: string;
  supabaseKey: string;
  customCredential: string;
}): CreateSiteInput {
  const endpoint = input.database === 'supabase' ? input.supabaseUrl.trim()
    : input.database === 'custom' ? input.customConnection.trim() : undefined;
  let credentialValue = '';
  if (input.database === 'supabase') credentialValue = input.supabaseKey;
  if (input.database === 'custom') credentialValue = input.customCredential;

  return {
    displayName: input.displayName,
    database: {
      kind: input.database,
      ...(input.database === 'custom' && input.customProviderLabel.trim() ? { label: input.customProviderLabel.trim() } : {}),
      ...(endpoint ? { endpoint } : {}),
      ...(credentialValue ? { credential: credentialValue } : {}),
    },
  };
}

export interface CreateWebsiteFormState {
  name: string;
  setName: Dispatch<SetStateAction<string>>;
  database: DatabaseProviderKind;
  setDatabase: Dispatch<SetStateAction<DatabaseProviderKind>>;
  supabaseUrl: string;
  setSupabaseUrl: Dispatch<SetStateAction<string>>;
  setHasSupabaseKey: Dispatch<SetStateAction<boolean>>;
  customProvider: string;
  setCustomProvider: Dispatch<SetStateAction<string>>;
  customConnection: string;
  setCustomConnection: Dispatch<SetStateAction<string>>;
  setHasCustomCredential: Dispatch<SetStateAction<boolean>>;
  supabaseKeyRef: RefObject<HTMLInputElement | null>;
  customCredentialRef: RefObject<HTMLInputElement | null>;
  canCreate: boolean;
  isSubmitting: boolean;
  formError: string | null;
  nameError?: string | null;
  handleSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

/**
 * The create-website onboarding form: every field, its derived validity, and submission.
 *
 * `hasSupabaseKey` tracks readiness, never the secret itself. The two password inputs stay
 * uncontrolled (`supabaseKeyRef`/`customCredentialRef`) so
 * React holds no copy of a credential anywhere in state or a re-render.
 */
export function useCreateWebsiteForm(
  { onCreate }: { onCreate: (input: CreateSiteInput) => Promise<void> }, _options: Record<string, never> = {},
): CreateWebsiteFormState {
  const [name, setName] = useState('');
  const [database, setDatabase] = useState<DatabaseProviderKind>('sqlite');
  const [supabaseUrl, setSupabaseUrl] = useState('');
  const [hasSupabaseKey, setHasSupabaseKey] = useState(false);
  const [customProvider, setCustomProvider] = useState('');
  const [customConnection, setCustomConnection] = useState('');
  // Custom credentials are optional; keep only readiness state, never the secret.
  const [, setHasCustomCredential] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const supabaseKeyRef = useRef<HTMLInputElement>(null);
  const customCredentialRef = useRef<HTMLInputElement>(null);
  const supabaseReady = supabaseUrl.trim().length > 0 && hasSupabaseKey;
  const customReady = customProvider.trim().length > 0 && customConnection.trim().length > 0;
  const nameError = name.length > 0 ? siteNameError({ name }) : null;
  const canCreate = siteNameError({ name }) === null && computeCanCreate({ name, database, supabaseReady, customReady });

  const handleSubmit = createWebsiteSubmitHandler({ name, database, customProvider, supabaseUrl, customConnection,
    supabaseKeyRef, customCredentialRef, canCreate, isSubmitting, setHasSupabaseKey, setHasCustomCredential,
    setFormError, setIsSubmitting, onCreate });

  return {
    name,
    setName,
    database,
    setDatabase,
    supabaseUrl,
    setSupabaseUrl,
    setHasSupabaseKey,
    customProvider,
    setCustomProvider,
    customConnection,
    setCustomConnection,
    setHasCustomCredential,
    supabaseKeyRef,
    customCredentialRef,
    canCreate,
    isSubmitting,
    formError,
    nameError,
    handleSubmit,
  };
}

/** Clear uncontrolled credentials before invoking the host, including when creation fails. */
function createWebsiteSubmitHandler({ name, database, customProvider, supabaseUrl, customConnection,
  supabaseKeyRef, customCredentialRef, canCreate, isSubmitting, setHasSupabaseKey, setHasCustomCredential,
  setFormError, setIsSubmitting, onCreate }: Pick<CreateWebsiteFormState,
    "name" | "database" | "customProvider" | "supabaseUrl" | "customConnection" | "supabaseKeyRef" | "customCredentialRef" |
    "canCreate" | "isSubmitting" | "setHasSupabaseKey" | "setHasCustomCredential"> & {
      setFormError: Dispatch<SetStateAction<string | null>>;
      setIsSubmitting: Dispatch<SetStateAction<boolean>>;
      onCreate: (input: CreateSiteInput) => Promise<void>;
    }, _optionalArgs = {}) {
  return async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (siteNameError({ name })) { setFormError(SITE_NAME_ERROR); return; }
    if (!canCreate || isSubmitting) return;

    const input = buildCreateProjectInput({
      displayName: name,
      database,
      customProviderLabel: customProvider,
      supabaseUrl,
      customConnection,
      supabaseKey: refValue({ ref: supabaseKeyRef }),
      customCredential: refValue({ ref: customCredentialRef }),
    });
    // Cleared immediately, before the async call, so the DOM never holds the
    // secret longer than it takes to read it — even if the submit fails.
    if (supabaseKeyRef.current) supabaseKeyRef.current.value = '';
    if (customCredentialRef.current) customCredentialRef.current.value = '';
    setHasSupabaseKey(false);
    setHasCustomCredential(false);

    setFormError(null);
    setIsSubmitting(true);
    try {
      await onCreate(input);
    } catch (error) {
      setFormError(humanSiteError({ error, fallback: 'Could not create website.' }));
    } finally {
      setIsSubmitting(false);
    }
  };
}
