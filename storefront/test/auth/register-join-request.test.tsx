import type { ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `specs/191-membership-join-requests/` T053 (FR-044, FR-050, FR-090;
 * `contracts/storefront-api.md` §1, §4) — the registration page on the join
 * path:
 *
 * - the optional note field is rendered only when the store offers join requests, and
 *   its value is sent as `joinRequestNote`.
 *
 * The acknowledgement after a registration is the same whatever the tax ID —
 * `register-check-email.test.tsx`.
 */

let locale = 'en-US';
let offered = false;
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
  getRegistrationOptions: vi.fn(async () => ({ enabled: false, countries: [], joinRequestsOffered: offered })),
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

function form(extra: Array<[string, string]> = []): FormData {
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
    ...extra,
  ] as Array<[string, string]>) {
    data.append(key, value);
  }
  return data;
}

beforeEach(() => {
  locale = 'en-US';
  offered = false;
  registerOrganization.mockReset();
  localeRedirect.mockClear();
});

describe('the join path of the registration (T053)', () => {
  it('sends a typed note as joinRequestNote, and nothing for an empty one', async () => {
    registerOrganization.mockResolvedValue({ outcome: 'registration_received' });
    await expect(registerFormAction(INITIAL_REGISTER_FORM_STATE, form([['joinRequestNote', '  I work in sales  ']]))).rejects.toThrow('redirected');
    expect(registerOrganization.mock.calls[0]?.[0]).toMatchObject({ joinRequestNote: 'I work in sales' });
    await expect(registerFormAction(INITIAL_REGISTER_FORM_STATE, form([['joinRequestNote', '   ']]))).rejects.toThrow('redirected');
    expect(registerOrganization.mock.calls[1]?.[0]).not.toHaveProperty('joinRequestNote');
  });

  it('renders the note field only when the store offers join requests', async () => {
    expect(await renderPage()).not.toContain('name="joinRequestNote"');
    offered = true;
    const html = await renderPage();
    expect(html).toContain('name="joinRequestNote"');
    expect(html).toMatch(/<textarea[^>]*maxLength="500"/);
    expect(html).toContain('Message to the company (optional)');
  });
});
