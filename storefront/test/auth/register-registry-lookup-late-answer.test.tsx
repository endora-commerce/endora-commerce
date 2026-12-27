// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RegisterFormState, RegisterFormValues, RegisterLookupState } from '../../lib/auth/register-form-state';
import type { RegisterLookupAction } from '../../components/auth/RegisterForm';

/**
 * The registration form while a registry answer is on its way, and after one: the answer fills only
 * what the buyer has not changed since the question, is dropped once it is about another company, and
 * what only the registry wrote does not stay beside another company's number. The test decides when
 * each answer arrives.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../lib/dictionary/pickers/CountryPicker', () => ({
  CountryPicker: (props: { id: string; name: string; value?: string; onChange?: (e: never) => void }) => (
    <input id={props.id} name={props.name} value={props.value} onChange={props.onChange as never} />
  ),
}));

const { RegisterForm } = await import('../../components/auth/RegisterForm');
const { INITIAL_REGISTER_FORM_STATE } = await import('../../lib/auth/register-form-state');

const FOUND: RegisterLookupState = {
  status: 'found',
  lookupId: 'A'.repeat(43),
  source: 'gus',
  vatStatus: 'active',
  activityStatus: 'active',
  noDetails: false,
};
const NOT_FOUND: RegisterLookupState = { ...FOUND, status: 'not_found', lookupId: null, source: null };
const COMPANY = { country: 'PL', organizationName: 'REGISTRY SA', street: 'Rejestrowa 9', postalCode: '80-001', city: 'Gdańsk' };
const FIRST = '5260250995';
const OTHER = '1234563218';

type Answer = Awaited<ReturnType<RegisterLookupAction>>;
let host: HTMLDivElement;
let root: Root;
let asked: Array<{ taxId: string; country: string; answer: (a: Answer) => Promise<void> }>;
let refuse: ((state: RegisterFormState) => RegisterFormState) | null;

/** Runs `step` and what it leads to: an action's answer and the end of its transition take several turns. */
const settled = (step: () => void) =>
  act(async () => {
    step();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const lookupAction: RegisterLookupAction = (input) =>
  new Promise((resolve) => {
    asked.push({ ...input, answer: (a) => settled(() => resolve(a)) });
  });

beforeEach(async () => {
  asked = [];
  refuse = null;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <RegisterForm
        locale="en-US"
        lookupEnabled
        action={async (state, data) => {
          const values = { ...state.values };
          for (const key of Object.keys(values) as Array<keyof RegisterFormValues>) values[key] = String(data.get(key) ?? '');
          return refuse ? refuse({ ...state, values }) : state;
        }}
        lookupAction={lookupAction}
        initialState={INITIAL_REGISTER_FORM_STATE}
      />,
    );
  });
  // jsdom does not read the button's `formNoValidate`, so the form carries it here.
  host.querySelector('form')!.noValidate = true;
});

afterEach(async () => {
  // React holds every pending transition together, other roots' too: an unanswered one would hold the next test's.
  for (const { answer } of asked) await answer({ lookup: NOT_FOUND, company: null });
  await act(async () => root.unmount());
  host.remove();
});

const input = (id: string) => host.querySelector<HTMLInputElement>(`#${id}`)!;
async function type(id: string, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(id), value);
    input(id).dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const button = () => host.querySelector<HTMLButtonElement>('button[value="lookup"]')!;
async function fetchCompany(): Promise<void> {
  await act(async () => button().click());
}
const status = () => host.querySelector('#org-lookup-status')!.textContent;
const fields = () => ({
  taxId: input('org-tax').value,
  country: input('addr-country').value,
  name: input('org-name').value,
  street: input('addr-street').value,
  postal: input('addr-postal').value,
  city: input('addr-city').value,
});
const REGISTRY_FIELDS = { country: 'PL', name: 'REGISTRY SA', street: 'Rejestrowa 9', postal: '80-001', city: 'Gdańsk' };
const reference = () => host.querySelector<HTMLInputElement>('input[name="registryLookupId"]')!.value;

describe('an answer that arrives after the buyer has typed on', () => {
  it('fills only the fields unchanged since the question, and marks only those', async () => {
    await type('org-tax', FIRST);
    await type('addr-city', 'Before the question');
    await fetchCompany();
    await type('org-name', 'Typed meanwhile');
    await asked[0]!.answer({ lookup: FOUND, company: COMPANY });
    expect(fields()).toEqual({ ...REGISTRY_FIELDS, taxId: FIRST, name: 'Typed meanwhile' });
    expect(status()).not.toBe('');
    expect(host.querySelector('#org-name-filled')).toBeNull();
    expect(host.querySelector('#addr-street-filled')).not.toBeNull();
  });

  it.each([
    ['tax ID', 'org-tax', OTHER, { taxId: OTHER, country: 'PL' }],
    ['country', 'addr-country', 'DE', { taxId: FIRST, country: 'DE' }],
  ])('is dropped, message included, when the %s has changed; the button then asks about the new one', async (_what, id, value, now) => {
    await type('org-tax', FIRST);
    await fetchCompany();
    expect(button().getAttribute('aria-disabled')).toBe('true');
    await type(id, value);
    await asked[0]!.answer({ lookup: FOUND, company: COMPANY });
    expect(fields()).toEqual({ ...now, name: '', street: '', postal: '', city: '' });
    expect(status()).toBe('');
    expect(reference()).toBe('');
    expect(button().getAttribute('aria-disabled')).toBeNull();
    await fetchCompany();
    expect(asked[1]).toMatchObject(now);
  });

  it('is used when the same number was only written differently meanwhile', async () => {
    await type('org-tax', FIRST);
    await fetchCompany();
    await type('org-tax', 'PL 526-025-09-95');
    await asked[0]!.answer({ lookup: FOUND, company: COMPANY });
    expect(fields()).toEqual({ ...REGISTRY_FIELDS, taxId: 'PL 526-025-09-95' });
  });
});

describe('another company after a successful lookup', () => {
  async function filledForm(): Promise<void> {
    await type('org-tax', FIRST);
    await fetchCompany();
    await asked[0]!.answer({ lookup: FOUND, company: COMPANY });
    expect(fields()).toEqual({ ...REGISTRY_FIELDS, taxId: FIRST });
  }

  it('clears what only the registry wrote and keeps what the buyer typed', async () => {
    await filledForm();
    await type('addr-street', 'Corrected 1');
    await type('org-tax', OTHER);
    expect(fields()).toEqual({ taxId: OTHER, country: 'PL', name: '', street: 'Corrected 1', postal: '', city: '' });
    expect(host.querySelector('.b2b-auth__filled')).toBeNull();
    expect(status()).toBe('');
  });

  it('clears them when the country changes', async () => {
    await filledForm();
    await type('addr-country', 'DE');
    expect(fields()).toEqual({ taxId: FIRST, country: 'DE', name: '', street: '', postal: '', city: '' });
  });

  it('keeps them when the same number is only written differently', async () => {
    await filledForm();
    await type('org-tax', '526-025-09-95');
    expect(fields()).toEqual({ ...REGISTRY_FIELDS, taxId: '526-025-09-95' });
  });

  it('keeps a value the buyer retyped, even one equal to the registry’s', async () => {
    await filledForm();
    await type('addr-city', 'Gdańs');
    await type('addr-city', 'Gdańsk');
    await type('org-tax', OTHER);
    expect(fields()).toMatchObject({ name: '', city: 'Gdańsk' });
  });

  it('still tells typed from fetched after a refused registration', async () => {
    await filledForm();
    await type('org-name', 'Corrected SA');
    refuse = (state) => ({ ...state, lookup: FOUND, error: { code: 'X', message: 'Refused.' } });
    await settled(() => host.querySelector<HTMLButtonElement>('button[value="register"]')!.click());
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Refused.');
    expect(document.activeElement).toBe(host.querySelector('[role="alert"]'));
    expect(host.querySelector('#org-name-filled')).toBeNull();
    await type('org-tax', OTHER);
    expect(fields()).toEqual({ taxId: OTHER, country: 'PL', name: 'Corrected SA', street: '', postal: '', city: '' });
  });

  it('leaves typed fields alone after a lookup that found nothing', async () => {
    await type('org-tax', FIRST);
    await type('org-name', 'Typed SA');
    await fetchCompany();
    await asked[0]!.answer({ lookup: NOT_FOUND, company: null });
    expect(status()).not.toBe('');
    await type('org-tax', OTHER);
    expect(fields()).toMatchObject({ taxId: OTHER, name: 'Typed SA' });
  });
});
