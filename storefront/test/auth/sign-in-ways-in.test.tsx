import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The ways in for somebody without a company account, linked only where the shop offers them. */
const state = { anonymousAccess: true, individuals: true as boolean | null, returns: true, guest: true };

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: 'en-US',
    anonymousAccess: state.anonymousAccess,
    ctx: { salesChannelCode: 'default', locale: 'en-US' },
    modules: { isPresent: (id: string) => id === 'returns' && state.returns },
    urlState: { languages: [], aliases: [], current: 'en-US' },
  }),
}));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('../../lib/api/customer-registration', () => ({
  getCustomerRegistrationOptions: async () =>
    state.individuals === null ? null : { allowRegistrationWithoutOrganization: state.individuals },
}));
vi.mock('../../lib/api/returns-guest', () => ({ getGuestAvailability: async () => state.guest }));
vi.mock('../../lib/dictionary/pickers/CountryPicker', () => ({ CountryPicker: () => null }));
vi.mock('../../components/newsletter/NewsletterConsent', () => ({ NewsletterConsent: () => null }));
vi.mock('../../lib/api/registry-lookup', () => ({
  REGISTRATION_OPTIONS_TAG: 'organizations:registration-options',
  getRegistrationOptions: async () => ({ enabled: false, countries: [] }),
  lookupCompany: vi.fn(),
}));

const { default: LoginPage } = await import('../../app/(auth)/login/page');
const { default: RegisterPage } = await import('../../app/(auth)/register/page');
const params = { searchParams: Promise.resolve({}) };
const login = async (): Promise<string> => renderToString(await LoginPage(params));
const register = async (): Promise<string> => renderToString(await RegisterPage(params));
const PERSONAL = 'href="/register-customer"';
const COMPLAINT = 'href="/returns/guest"';

beforeEach(() => Object.assign(state, { anonymousAccess: true, individuals: true, returns: true, guest: true }));

describe('the sign-in and company registration pages', () => {
  it('link to the personal account and the complaint without an account', async () => {
    const html = await login();
    expect(html).toContain(PERSONAL);
    expect(html).toContain(COMPLAINT);
    expect(await register()).toContain(PERSONAL);
  });

  it.each([false, null])('do not link to a personal account the shop does not offer (%s)', async (individuals) => {
    state.individuals = individuals;
    expect(await login()).not.toContain(PERSONAL);
    expect(await register()).not.toContain(PERSONAL);
  });

  it.each([{ guest: false }, { returns: false }])('do not link to the complaint while it is off (%j)', async (over) => {
    Object.assign(state, over);
    expect(await login()).not.toContain(COMPLAINT);
  });

  it('link to neither in a store closed to visitors', async () => {
    state.anonymousAccess = false;
    const html = `${await login()}${await register()}`;
    expect(html).not.toContain(PERSONAL);
    expect(html).not.toContain(COMPLAINT);
  });
});
