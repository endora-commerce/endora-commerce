// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RegisterFormState } from '../../lib/auth/register-form-state';

/** Issue #3897 — both registration forms say that the account is being created, and take no second press meanwhile. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const page = vi.hoisted(() => ({ locale: 'en-US', registered: 0, answer: () => {} }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: page.locale,
    anonymousAccess: true,
    ctx: { salesChannelCode: 'trade', locale: page.locale },
    modules: { isPresent: () => true },
  }),
}));
vi.mock('../../lib/session', () => ({ setSessionCookie: vi.fn() }));
vi.mock('../../components/newsletter/NewsletterConsent', () => ({ NewsletterConsent: () => null }));
vi.mock('../../lib/i18n/navigation', () => ({ localeRedirect: async () => undefined }));
vi.mock('../../lib/api/customer-registration', () => ({
  getCustomerRegistrationOptions: async () => ({ allowRegistrationWithoutOrganization: true }),
}));
vi.mock('../../lib/api/auth', () => ({
  registerStandaloneCustomer: () => {
    page.registered += 1;
    return new Promise((resolve) => { page.answer = () => resolve({}); });
  },
}));
vi.mock('../../lib/dictionary/pickers/CountryPicker', () => ({ CountryPicker: () => null }));

const { default: RegisterCustomerPage } = await import('../../app/(auth)/register-customer/page');
const { RegisterForm } = await import('../../components/auth/RegisterForm');
const { INITIAL_REGISTER_FORM_STATE } = await import('../../lib/auth/register-form-state');

let host: HTMLDivElement;
let root: Root;
const settled = (step: () => void) =>
  act(async () => {
    step();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const button = () => host.querySelector<HTMLButtonElement>('.b2b-auth__actions button')!;
const submit = () => settled(() => host.querySelector('form')!.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true })));

beforeEach(() => {
  page.registered = 0;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe.each([
  ['en-US', 'Create account', 'Creating account…'],
  ['pl-PL', 'Załóż konto', 'Zakładanie konta…'],
])('while the account is being created (%s)', (locale, idle, busy) => {
  it('the personal registration', async () => {
    page.locale = locale;
    const tree = (await RegisterCustomerPage({ searchParams: Promise.resolve({}) })) as ReactElement;
    await settled(() => root.render(tree));
    expect(button().textContent).toBe(idle);
    await submit();
    expect(page.registered).toBe(1);
    expect(button().textContent).toBe(busy);
    expect(button().disabled).toBe(true);
    await settled(() => page.answer());
    expect(button().textContent).toBe(idle);
  });

  it('the registration of an organization, and not during a registry lookup', async () => {
    let answer: (state: RegisterFormState) => void = () => {};
    let registrations = 0;
    await settled(() =>
      root.render(
        <RegisterForm
          locale={locale}
          lookupEnabled
          lookupAction={() => new Promise(() => {})}
          action={() => {
            registrations += 1;
            return new Promise((resolve) => { answer = resolve; });
          }}
          initialState={INITIAL_REGISTER_FORM_STATE}
        />,
      ),
    );
    await settled(() => host.querySelector<HTMLButtonElement>('button[value="lookup"]')!.click());
    expect(button().textContent).toBe(idle);
    expect(button().disabled).toBe(false);

    await submit();
    expect(button().textContent).toBe(busy);
    expect(button().disabled).toBe(true);
    // Enter in a field goes through the hidden default button.
    await submit();
    expect(registrations).toBe(1);

    await settled(() => answer({ ...INITIAL_REGISTER_FORM_STATE }));
    expect(button().textContent).toBe(idle);
    expect(button().disabled).toBe(false);
  });
});
