import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #3292 — a Polish tax id whose last digit does not match is refused on the registration
 * form, at the field, before anything is sent: the same rule (`taxIdProblem`) the backend applies.
 * A refusal the backend gives anyway (`422 ORGANIZATION_TAX_ID_INVALID`) lands on the same field.
 * Synthetic ids: `1234567890` fails the check digit, `5260000005` passes.
 */

let locale = 'en-US';
const registerOrganization = vi.fn();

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
vi.mock('../../lib/api/auth', () => ({ registerOrganization: (...args: unknown[]) => registerOrganization(...args) }));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (path: string): Promise<never> => {
    throw new Error(`redirect ${path}`);
  },
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));

const { registerFormAction } = await import('../../app/(auth)/register/actions');
const { INITIAL_REGISTER_FORM_STATE } = await import('../../lib/auth/register-form-state');
const { RegisterForm } = await import('../../components/auth/RegisterForm');
const { StorefrontApiError } = await import('../../lib/api/client');

function form(taxId: string, country = 'PL'): FormData {
  const data = new FormData();
  for (const [key, value] of [
    ['intent', 'register'],
    ['organizationName', 'Acme'],
    ['taxId', taxId],
    ['country', country],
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
});

describe('the registration form and a Polish tax id’s check digit (#3292)', () => {
  it('refuses a wrong last digit at the tax ID field, sends nothing and keeps what was typed', async () => {
    const state = await registerFormAction(INITIAL_REGISTER_FORM_STATE, form('123-456-78-90'));
    expect(registerOrganization).not.toHaveBeenCalled();
    expect(state.fieldErrors?.['organization.taxId']).toEqual({
      code: 'ORGANIZATION_TAX_ID_INVALID',
      message: 'Check the tax ID: the last digit does not match.',
    });
    expect(state.values).toMatchObject({ taxId: '123-456-78-90', organizationName: 'Acme', email: 'anna@example.test' });
  });

  it('says it in Polish on a Polish page', async () => {
    locale = 'pl-PL';
    const state = await registerFormAction(INITIAL_REGISTER_FORM_STATE, form('PL1234567890', 'DE'));
    expect(state.fieldErrors?.['organization.taxId']?.message).toBe('Sprawdź numer NIP: ostatnia cyfra się nie zgadza.');
  });

  it('sends a valid Polish id and another country’s id on', async () => {
    registerOrganization.mockResolvedValue(undefined);
    await expect(registerFormAction(INITIAL_REGISTER_FORM_STATE, form('526-000-00-05'))).rejects.toThrow(/redirect/);
    await expect(registerFormAction(INITIAL_REGISTER_FORM_STATE, form('DE123456789'))).rejects.toThrow(/redirect/);
    expect(registerOrganization).toHaveBeenCalledTimes(2);
  });

  it('puts the backend’s own refusal on the same field', async () => {
    registerOrganization.mockRejectedValue(
      new StorefrontApiError(422, 'ORGANIZATION_TAX_ID_INVALID', 'Check the tax ID: the last digit does not match.', 'req-1', {
        field: 'organization.taxId',
        problem: 'tax_id_checksum',
      }),
    );
    const state = await registerFormAction(INITIAL_REGISTER_FORM_STATE, form('5260000005'));
    expect(state.fieldErrors?.['organization.taxId']).toEqual({
      code: 'ORGANIZATION_TAX_ID_INVALID',
      message: 'Check the tax ID: the last digit does not match.',
    });
  });

  it('shows the refusal under the tax ID input, which is marked invalid and points at it', () => {
    const html = renderToString(
      <RegisterForm
        locale="en-US"
        lookupEnabled={false}
        action={vi.fn()}
        lookupAction={vi.fn()}
        initialState={{
          ...INITIAL_REGISTER_FORM_STATE,
          values: { ...INITIAL_REGISTER_FORM_STATE.values, taxId: '1234567890', country: 'PL' },
          error: { code: 'ORGANIZATION_TAX_ID_INVALID', message: 'Check the tax ID: the last digit does not match.' },
          fieldErrors: {
            'organization.taxId': { code: 'ORGANIZATION_TAX_ID_INVALID', message: 'Check the tax ID: the last digit does not match.' },
          },
        }}
      />,
    ).replace(/<!-- -->/g, '');
    const input = /<input[^>]*id="org-tax"[^>]*>/.exec(html)?.[0] ?? '';
    expect(input).toContain('aria-invalid="true"');
    expect(input).toMatch(/aria-describedby="[^"]*org-tax-error/);
    expect(html).toMatch(/<p[^>]*id="org-tax-error"[^>]*>Check the tax ID: the last digit does not match\.<\/p>/);
  });
});
