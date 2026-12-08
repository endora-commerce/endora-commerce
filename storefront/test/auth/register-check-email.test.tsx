import type { ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The registration page tells every registrant the same thing once the form is
 * sent — check your e-mail — because the backend answers every tax ID with one
 * `202 registration_received` and says what happened by e-mail. The page names
 * no company, no tax ID and no address, and the acknowledgement is announced
 * as a status.
 */

let locale = 'en-US';
const registerOrganization = vi.fn();
const localeRedirect = vi.fn(async (_path: string): Promise<never> => {
  throw new Error('redirected');
});

vi.mock('../../lib/server-context', () => ({
  getServerContext: vi.fn(async () => ({
    locale,
    anonymousAccess: true,
    ctx: { salesChannelCode: 'trade', locale },
    modules: { isPresent: () => true },
    urlState: { languages: [], aliases: [], current: locale },
  })),
}));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('../../lib/dictionary/pickers/CountryPicker', () => ({
  CountryPicker: (props: { id: string; name: string; value?: string }) => (
    <select id={props.id} name={props.name} value={props.value} onChange={() => undefined}>
      <option value={props.value}>{props.value}</option>
    </select>
  ),
}));
vi.mock('../../lib/api/registry-lookup', () => ({
  REGISTRATION_OPTIONS_TAG: 'organizations:registration-options',
  getRegistrationOptions: vi.fn(async () => ({ enabled: false, countries: [], joinRequestsOffered: false })),
  lookupCompany: vi.fn(),
}));
vi.mock('../../lib/api/custom-field-input', () => ({ getRegistrationCustomFields: vi.fn(async () => ({ organization: [], customer: [] })) }));
vi.mock('../../lib/api/related-payers', () => ({ lookupPayerInvitation: vi.fn(async () => null) }));
vi.mock('../../lib/api/auth', () => ({ registerOrganization: (...args: unknown[]) => registerOrganization(...args) }));
vi.mock('../../lib/i18n/navigation', () => ({ localeRedirect: (path: string) => localeRedirect(path) }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));

const { default: RegisterPage } = await import('../../app/(auth)/register/page');
const { registerFormAction } = await import('../../app/(auth)/register/actions');
const { INITIAL_REGISTER_FORM_STATE } = await import('../../lib/auth/register-form-state');

async function renderPage(searchParams: Record<string, string> = {}): Promise<string> {
  const element = await RegisterPage({ searchParams: Promise.resolve(searchParams) });
  return renderToString(element as ReactElement).replace(/<!-- -->/g, '');
}

function form(): FormData {
  const data = new FormData();
  for (const [key, value] of [
    ['intent', 'register'],
    ['organizationName', 'Acme'],
    ['taxId', 'PL5260250995'],
    ['country', 'PL'],
    ['street', 'ul. Testowa 1'],
    ['postalCode', '00-001'],
    ['city', 'Warszawa'],
    ['firstName', 'Anna'],
    ['lastName', 'Nowak'],
    ['email', 'anna@example.test'],
    ['password', 'a-very-strong-password'],
  ] as Array<[string, string]>) {
    data.append(key, value);
  }
  return data;
}

beforeEach(() => {
  locale = 'en-US';
  registerOrganization.mockReset();
  localeRedirect.mockClear();
});

describe('the registration acknowledgement', () => {
  it('redirects a received registration to ?status=submitted, with nothing personal in the URL', async () => {
    registerOrganization.mockResolvedValue({ outcome: 'registration_received' });
    await expect(registerFormAction(INITIAL_REGISTER_FORM_STATE, form())).rejects.toThrow('redirected');
    expect(localeRedirect).toHaveBeenCalledWith('/register?status=submitted');
  });

  it('renders one check-your-e-mail state, announced as a status, in English and Polish', async () => {
    const en = await renderPage({ status: 'submitted' });
    expect(en).toContain('Check your e-mail');
    expect(en).toContain('We have sent a message to the address you entered. It tells you what happens next with your registration.');
    expect(en).toMatch(/role="status"/);
    expect(en).toContain('href="/login"');
    expect(en).not.toContain('PL5260250995');
    locale = 'pl-PL';
    const pl = await renderPage({ status: 'submitted' });
    expect(pl).toContain('Sprawdź skrzynkę e-mail');
    expect(pl).toContain('Wysłaliśmy wiadomość na podany adres. Znajdziesz w niej informację, co dalej z Twoją rejestracją.');
  });

  it('renders the same state for the earlier acknowledgement links', async () => {
    const submitted = await renderPage({ status: 'submitted' });
    expect(await renderPage({ status: 'pending' })).toBe(submitted);
    expect(await renderPage({ status: 'join-requested' })).toBe(submitted);
  });
});
