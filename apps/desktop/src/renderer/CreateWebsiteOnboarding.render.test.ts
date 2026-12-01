/**
 * @file `CreateWebsiteOnboarding` rendered from its own module into a real React root under jsdom
 * (`app/component-harness.ts`), driven with real DOM events.
 *
 * The component takes its hooks as injectable props (see its own doc comment), so each test puts
 * the layout straight into one state with a plain stub form hook and asserts what is on screen and
 * what reached the stub. One test renders with the REAL default hooks, which proves the defaults
 * are wired. The shared harness publishes `React` as a global first, which the classic JSX
 * transform `npm test` compiles the `.tsx` with needs.
 */
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { createElement } from 'react';
import { act, dom, installBridge, mount, type Mounted, type TestContext } from './app/component-harness.js';
import { closeHost } from './app-render-harness.js';
import { CreateWebsiteOnboarding } from './CreateWebsiteOnboarding.js';
import type { CreateWebsiteFormState, useCreateWebsiteForm } from './use-create-website-form.hooks.js';
import type { CreateSiteInput } from '../contracts/project.js';

after(closeHost);

type Calls = Record<string, unknown[][]>;

function recorder(calls: Calls, name: string) {
  return (...args: unknown[]) => { (calls[name] ??= []).push(args); };
}

function setup(t: TestContext, { form = {}, destinationHint = 'Checking website destination…' }: {
  form?: Partial<CreateWebsiteFormState>;
  destinationHint?: string;
} = {}) {
  const calls: Calls = {};
  const supabaseKeyRef = { current: null as HTMLInputElement | null };
  const customCredentialRef = { current: null as HTMLInputElement | null };
  let formReceived: unknown;
  const onCreate = async (_input: CreateSiteInput) => {};
  const state: CreateWebsiteFormState = {
    name: '', setName: recorder(calls, 'setName') as never,
    database: 'sqlite', setDatabase: recorder(calls, 'setDatabase') as never,
    supabaseUrl: '', setSupabaseUrl: recorder(calls, 'setSupabaseUrl') as never,
    setHasSupabaseKey: recorder(calls, 'setHasSupabaseKey') as never,
    customProvider: '', setCustomProvider: recorder(calls, 'setCustomProvider') as never,
    customConnection: '', setCustomConnection: recorder(calls, 'setCustomConnection') as never,
    setHasCustomCredential: recorder(calls, 'setHasCustomCredential') as never,
    supabaseKeyRef, customCredentialRef,
    slug: '', canCreate: false, isSubmitting: false, formError: null,
    handleSubmit: recorder(calls, 'handleSubmit') as never,
    ...form,
  };
  const useForm: typeof useCreateWebsiteForm = ({ onCreate: received }) => { formReceived = received; return state; };
  const onBack = recorder(calls, 'onBack') as () => void;
  const view = mount({ t, element: createElement(CreateWebsiteOnboarding, {
    onBack, onCreate, useForm,
    useDestination: ({ name }) => { recorder(calls, 'planName')(name); return destinationHint; },
  }) });
  return { view, calls, state, onCreate, formReceived: () => formReceived };
}

const field = (view: Mounted, placeholder: string) => view.container.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`);
const radio = (view: Mounted, value: string) => view.container.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)!;
const submit = (view: Mounted) => view.container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const headings = (view: Mounted) => view.all({ selector: 'h3' }).map((heading) => heading.textContent);
const nameHint = (view: Mounted) => view.container.querySelector('.create-field__hint')?.textContent;
const isInfoTip = (element: Element) => element.classList.contains('info-tip');
const actionButtons = (view: Mounted) => view.all({ selector: 'button' }).filter((button) => !isInfoTip(button));
const NAME = 'e.g. Corner Bakery';
const SUPABASE_URL = 'https://your-project.supabase.co';
const CUSTOM_PROVIDER = 'e.g. Neon, PlanetScale, Turso';
const TOKEN = 'Paste an access token';
const READINESS = /UI onboarding is ready/;

test('CreateWebsiteOnboarding: starts on the SQLite default with no slug, a disabled submit and no vendor fields', (t) => {
  const { view } = setup(t);
  const radios = view.all({ selector: 'input[type="radio"]' }) as HTMLInputElement[];
  assert.deepEqual(radios.map((r) => [r.value, r.checked, r.disabled]), [
    ['sqlite', true, false], ['supabase', false, true], ['custom', false, true],
  ]);
  assert.equal(nameHint(view), 'Checking website destination…');
  assert.deepEqual(view.all({ selector: 'dd' }), [], 'the hidden instance summary renders no values');
  assert.equal(submit(view).disabled, true);
  assert.equal(submit(view).textContent, 'Create local instance');
  assert.equal(view.container.querySelector('[role="alert"]'), null);
  assert.equal(headings(view).includes('Connect services'), false);
  assert.equal(field(view, SUPABASE_URL), null);
  assert.equal(field(view, CUSTOM_PROVIDER), null);
  const selected = view.all({ selector: 'label.database-option.is-selected' });
  assert.equal(selected.length, 1);
  assert.equal(selected[0]!.querySelector('input')?.value, 'sqlite');
});

test('CreateWebsiteOnboarding: shows the planned sites-home destination and enables submit once the form says it can create', (t) => {
  const { view, calls } = setup(t, { form: { name: 'Corner Bakery', slug: 'corner-bakery', canCreate: true }, destinationHint: 'Creates ~/Documents/Tovu/sites/corner-bakery-2' });
  const name = field(view, NAME)!;
  assert.equal(name.value, 'Corner Bakery');
  assert.equal(name.maxLength, 200);
  assert.deepEqual(calls.planName?.at(-1), ['Corner Bakery'], 'the destination is planned for the typed name');
  assert.equal(nameHint(view), 'Creates ~/Documents/Tovu/sites/corner-bakery-2');
  assert.deepEqual(view.all({ selector: 'dd' }), [], 'the workspace preview lives only under the name field');
  assert.equal(submit(view).disabled, false);
});

test('CreateWebsiteOnboarding: keeps submit disabled and relabelled while a create is in flight', (t) => {
  const { view } = setup(t, { form: { slug: 'x', canCreate: true, isSubmitting: true } });
  assert.equal(submit(view).disabled, true);
  assert.equal(submit(view).textContent, 'Creating…');
});

test('CreateWebsiteOnboarding: renders a footer only for the exact submission error', (t) => {
  const { view } = setup(t, { form: { formError: 'Port 4100 is already in use.' } });
  const alerts = view.all({ selector: '[role="alert"]' });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]!.textContent, 'Port 4100 is already in use.');
  const footers = view.all({ selector: 'footer' });
  assert.equal(footers.length, 1);
  assert.equal(footers[0]!.textContent, 'Port 4100 is already in use.');
  assert.equal(alerts[0]!.closest('footer'), footers[0]);
  assert.doesNotMatch(view.text(), READINESS);
});

test('CreateWebsiteOnboarding: every form control reaches its own setter, submit reaches the form hook, both back controls reach onBack', async (t) => {
  const { view, calls, onCreate, formReceived } = setup(t);
  assert.equal(formReceived(), onCreate, 'the form submits through the supplied create callback');
  await view.type({ input: field(view, NAME)!, value: 'Bakery' });
  await view.click({ el: radio(view, 'supabase') });
  for (const button of view.all({ selector: 'button[type="button"]' }).filter((button) => !isInfoTip(button))) await view.click({ el: button });
  await act(async () => { view.container.querySelector('form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
  assert.deepEqual(calls.setName, [['Bakery']]);
  assert.equal(calls.setDatabase, undefined, 'unavailable providers cannot change the database');
  assert.equal(calls.onBack?.length, 2);
  assert.equal(calls.handleSubmit?.length, 1);
});

test('CreateWebsiteOnboarding: with the real default hooks, SQLite is selected, submit is disabled and no services show yet', (t) => {
  // Main never answers the destination plan here, so the real `useNewSiteDir` is still checking.
  installBridge({ t, bridge: { planNewDir: () => new Promise(() => {}) } });
  const view = mount({ t, element: createElement(CreateWebsiteOnboarding, { onBack: () => {}, onCreate: async () => {} }) });
  assert.equal(radio(view, 'sqlite').checked, true);
  assert.equal(submit(view).disabled, true);
  assert.equal(submit(view).className, 'button button--primary');
  assert.equal(submit(view).textContent, 'Create local instance');
  assert.equal(headings(view).includes('Connect services'), false);
  assert.match(view.text(), /Checking website destination…/);
});

test('CreateWebsiteOnboarding: the two database options this app cannot provision carry a "Soon" tag; SQLite does not', (t) => {
  const { view } = setup(t);
  const soon = (value: string) => [...radio(view, value).closest('label')!.querySelectorAll('.database-option__soon')].map((tag) => tag.textContent);
  for (const value of ['supabase', 'custom']) {
    assert.deepEqual(soon(value), ['Soon'], `${value} must say Soon`);
  }
  assert.deepEqual(soon('sqlite'), [], 'SQLite is available now, so it carries no tag');
});

test('CreateWebsiteOnboarding: the owner-hidden Instance copy section and its description are absent', (t) => {
  const { view } = setup(t);
  assert.equal(headings(view).includes('Instance copy'), false);
  assert.doesNotMatch(view.text(), /Tovu will create a separate workspace from the selected release\./);
  assert.deepEqual(view.all({ selector: 'dl' }), []);
  assert.doesNotMatch(view.text(), /Runner will create/);
});

test('CreateWebsiteOnboarding: no footer or readiness text renders without an error, and both action buttons remain', (t) => {
  for (const formError of [null, '']) {
    const { view } = setup(t, { form: { formError } });
    assert.deepEqual(view.all({ selector: 'footer' }), []);
    assert.doesNotMatch(view.text(), READINESS);
    assert.deepEqual(actionButtons(view).map((button) => button.textContent), ['← All websites', 'Cancel', 'Create local instance']);
  }
});

test('CreateWebsiteOnboarding: D-02 an oversized draft shows the exact inline validation inside the name field', (t) => {
  const message = 'A name must be 1 to 200 characters, not counting spaces at either end.';
  const { view } = setup(t, { form: { name: 'x'.repeat(248), nameError: message, canCreate: false } });
  const name = field(view, NAME)!;
  assert.equal(name.maxLength, 200);
  assert.equal(name.getAttribute('aria-invalid'), 'true');
  const alert = view.container.querySelector('[role="alert"]');
  assert.equal(alert?.textContent, message);
  assert.equal(alert?.closest('label'), name.closest('label'), 'the message sits inside the name field');
  assert.equal(submit(view).disabled, true);
});

test('CreateWebsiteOnboarding: section explanations are ⓘ tooltips beside their headings, not loose sentences (owner 2026-10-11)', (t) => {
  const { view } = setup(t);
  const explanations = [
    'Each website gets an isolated directory, database, port, and Tovu release.',
    'Name the isolated workspace for this Tovu instance.',
    'SQLite is the zero-configuration default. Bring a hosted vendor when you need one.',
  ];
  const tips = view.all({ selector: 'button.info-tip' });
  assert.deepEqual(tips.map((tip) => [tip.getAttribute('type'), tip.getAttribute('aria-label'), tip.getAttribute('data-tooltip')]), explanations.map((line) => ['button', line, line]));
  assert.ok(tips.every((tip) => tip.classList.contains('jini-tooltip')), 'the TooltipLayer shows the text');
  const paragraphs = view.all({ selector: 'p' }).map((paragraph) => paragraph.textContent);
  for (const line of explanations) assert.equal(paragraphs.includes(line), false, line);
});
