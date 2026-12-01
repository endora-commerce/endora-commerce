import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import type { CustomerCustomField } from '@endora-commerce/contracts';
import { StorefrontApiError } from '../../lib/api/client';
import { account } from '../../lib/i18n/messages/account';
import { visibleText } from './i18n/text';

/**
 * Issue #2067 — the Organization's custom fields on the company page
 * (`/organization`), the `organization.account` input surface.
 *
 * Every member reads the fields the store shows customers, each value as the
 * buyer understands it (an option's label, Yes / No, "Not provided" for none).
 * A member who may edit them — the API says so per field with `editable` —
 * gets a form with those fields instead, seeded with the stored values. The
 * save sends only the fields whose value changed — an emptied one as `null`, so
 * it is cleared — and never one that was empty and still is, so a required
 * field the Organization never filled does not block saving another, and an
 * unset yes/no does not turn into "No" (PR #2076 review).
 * A refusal comes back as state, with each refused field named beside it and
 * everything as typed; a success lands on the page with a saved notice.
 *
 * The page is an async server component rendered with `renderToString`
 * against mocked transports; the action is called with a `FormData`.
 */

let locale = 'en-US';
let fields: CustomerCustomField[] = [];
let failure: Error | null = null;
const sent: Array<Record<string, unknown>> = [];

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'session',
  getAnonCartCookie: async () => null,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale, ctx: { locale } }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({
    customerAccount: { id: 'acc-1', organizationRole: { id: 'r', kind: 'administrator', name: 'Administrator' }, permissions: [] },
    organization: {
      id: 'org-1',
      name: 'Acme',
      isPersonal: false,
      taxId: 'PL5260250274',
      status: 'active',
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'ul. Prosta 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
    },
    impersonation: null,
  }),
}));
vi.mock('../../lib/api/organization-custom-fields', () => ({
  getOrganizationCustomFields: async () => fields,
  updateOrganizationCustomFields: async (_session: string, _ctx: unknown, values: Record<string, unknown>) => {
    sent.push(values);
    if (failure) throw failure;
    return fields;
  },
}));

const { default: OrganizationPage } = await import('../../app/(account)/organization/page');
const { updateOrganizationCustomFieldsAction } = await import('../../app/(account)/organization/actions');
const { IDLE_ACCOUNT_CUSTOM_FIELDS } = await import('../../lib/account/organization-custom-fields');

function field(overrides: Partial<CustomerCustomField> & Pick<CustomerCustomField, 'key' | 'label'>): CustomerCustomField {
  return { valueType: 'text', required: false, options: [], sortOrder: 0, value: null, editable: false, ...overrides };
}

const KSEF = field({
  key: 'ksef_type',
  label: 'KSeF invoice type',
  valueType: 'select',
  options: [
    { value: 'b2b', label: 'Business' },
    { value: 'b2c', label: 'Consumer' },
  ],
  value: 'b2b',
});
const INDUSTRY = field({ key: 'industry', label: 'Industry', value: 'Wholesale' });
const EXPORTS = field({ key: 'exports', label: 'Exports abroad', valueType: 'boolean', value: true });
const SOURCE = field({ key: 'source', label: 'How you found us', value: null });

async function page(searchParams: Record<string, string> = {}): Promise<string> {
  const tree = await OrganizationPage({ searchParams: Promise.resolve(searchParams) });
  return renderToString(<>{tree as ReactNode}</>).replaceAll('<!-- -->', '');
}

function form(entries: Array<[string, string]>): FormData {
  const data = new FormData();
  for (const [k, v] of entries) data.append(k, v);
  return data;
}

async function rejection(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('expected the call to redirect');
}

beforeEach(() => {
  locale = 'en-US';
  failure = null;
  sent.length = 0;
  fields = [KSEF, INDUSTRY, EXPORTS, SOURCE];
});

describe('/organization — the custom fields a member reads', () => {
  it('shows every field with its value as the buyer understands it, and no form', async () => {
    const text = visibleText(await page());
    expect(text).toContain('KSeF invoice type Business');
    expect(text).toContain('Industry Wholesale');
    expect(text).toContain('Exports abroad Yes');
    expect(text).toContain('How you found us Not provided');
    expect(text).not.toContain('b2b');
    expect(await page()).not.toContain('<form');
  });

  it('renders no section when the store shows no field', async () => {
    fields = [];
    expect(visibleText(await page())).not.toContain('Additional information');
  });

  it('reads in Polish', async () => {
    locale = 'pl-PL';
    const text = visibleText(await page());
    expect(text).toContain('Dodatkowe informacje');
    expect(text).toContain('Exports abroad Tak');
    expect(text).toContain('How you found us Nie podano');
  });
});

describe('/organization — the fields a member may edit', () => {
  beforeEach(() => {
    fields = [{ ...KSEF, editable: true }, { ...INDUSTRY, editable: true }, EXPORTS];
  });

  it('puts the editable fields in a form seeded with their values, and keeps the others read-only', async () => {
    const out = await page();
    expect(out).toContain('<form');
    expect(out).toMatch(/<input[^>]*name="cf\.organization\.industry"[^>]*value="Wholesale"/);
    expect(out).toMatch(/<input[^>]*value="b2b"[^>]*checked=""|<input[^>]*checked=""[^>]*value="b2b"/);
    expect(out).not.toContain('name="cf.organization.exports"');
    expect(visibleText(out)).toContain('Exports abroad Yes');
  });

  it('says the changes were saved after a successful save', async () => {
    expect(visibleText(await page({ status: 'saved' }))).toContain('Your changes have been saved.');
  });

  it('sends the changed fields, an emptied one as null, and lands on the page saved', async () => {
    const target = await rejection(
      updateOrganizationCustomFieldsAction(
        IDLE_ACCOUNT_CUSTOM_FIELDS,
        form([
          ['cf.organization.ksef_type', 'b2c'],
          ['cf.organization.industry', '   '],
          // A field the form did not offer is never sent.
          ['cf.organization.exports', 'false'],
        ]),
      ),
    );
    expect(target).toBe('redirect /organization?status=saved');
    expect(sent).toEqual([{ ksef_type: 'b2c', industry: null }]);
  });

  it('never sends a field left as it was stored', async () => {
    await rejection(
      updateOrganizationCustomFieldsAction(
        IDLE_ACCOUNT_CUSTOM_FIELDS,
        form([
          ['cf.organization.ksef_type', 'b2b'],
          ['cf.organization.industry', 'Retail'],
        ]),
      ),
    );
    expect(sent).toEqual([{ industry: 'Retail' }]);
  });

  it('never sends a field that was empty and still is — a required one included', async () => {
    fields = [
      { ...INDUSTRY, editable: true },
      { ...SOURCE, editable: true, required: true },
      { ...EXPORTS, value: null, editable: true },
      field({ key: 'regions', label: 'Regions', valueType: 'multiselect', options: [{ value: 'eu', label: 'EU' }], editable: true }),
    ];
    await rejection(
      updateOrganizationCustomFieldsAction(
        IDLE_ACCOUNT_CUSTOM_FIELDS,
        form([
          ['cf.organization.industry', 'Retail'],
          ['cf.organization.source', ''],
          // An unticked checkbox posts only its hidden `false`.
          ['cf.organization.exports', 'false'],
        ]),
      ),
    );
    expect(sent).toEqual([{ industry: 'Retail' }]);
  });

  it('reads a number and a multiselect as stored, whatever their spelling or order', async () => {
    fields = [
      field({ key: 'staff', label: 'Staff', valueType: 'number', value: 5, editable: true }),
      field({
        key: 'regions',
        label: 'Regions',
        valueType: 'multiselect',
        options: [
          { value: 'eu', label: 'EU' },
          { value: 'us', label: 'US' },
        ],
        value: ['eu', 'us'],
        editable: true,
      }),
    ];
    await rejection(
      updateOrganizationCustomFieldsAction(
        IDLE_ACCOUNT_CUSTOM_FIELDS,
        form([
          ['cf.organization.staff', '5,0'],
          ['cf.organization.regions', 'us'],
          ['cf.organization.regions', 'eu'],
        ]),
      ),
    );
    expect(sent).toEqual([]);
  });

  it('sends an unticked yes/no that was stored as yes', async () => {
    fields = [{ ...EXPORTS, editable: true }];
    await rejection(updateOrganizationCustomFieldsAction(IDLE_ACCOUNT_CUSTOM_FIELDS, form([['cf.organization.exports', 'false']])));
    expect(sent).toEqual([{ exports: false }]);
  });

  it('sends nothing and lands on the page saved when nothing changed', async () => {
    const target = await rejection(
      updateOrganizationCustomFieldsAction(
        IDLE_ACCOUNT_CUSTOM_FIELDS,
        form([
          ['cf.organization.ksef_type', 'b2b'],
          ['cf.organization.industry', ' Wholesale '],
        ]),
      ),
    );
    expect(target).toBe('redirect /organization?status=saved');
    expect(sent).toEqual([]);
  });

  it('answers a refusal as state, each refused field named beside it, everything as typed', async () => {
    failure = new StorefrontApiError(422, 'CUSTOM_FIELD_VALUE_INVALID', 'One or more custom fields are invalid.', undefined, [
      { field: 'industry', code: 'out_of_range', message: 'This value is too long.' },
    ]);
    const state = await updateOrganizationCustomFieldsAction(
      IDLE_ACCOUNT_CUSTOM_FIELDS,
      form([
        ['cf.organization.ksef_type', 'b2c'],
        ['cf.organization.industry', 'x'.repeat(5)],
      ]),
    );
    expect(state.error).toBe('CUSTOM_FIELD_VALUE_INVALID');
    expect(state.fieldErrors).toEqual({ 'organization.industry': { code: 'out_of_range', message: 'This value is too long.' } });
    expect(state.typed).toEqual({ ksef_type: 'b2c', industry: 'xxxxx' });
  });

  it('answers a refused permission as state', async () => {
    failure = new StorefrontApiError(403, 'ORGANIZATION_PERMISSION_REQUIRED', 'Forbidden');
    const state = await updateOrganizationCustomFieldsAction(
      IDLE_ACCOUNT_CUSTOM_FIELDS,
      form([['cf.organization.industry', 'Retail']]),
    );
    expect(state.error).toBe('ORGANIZATION_PERMISSION_REQUIRED');
  });

  it('sends nothing and goes back to the page when no field is editable', async () => {
    fields = [EXPORTS];
    expect(await rejection(updateOrganizationCustomFieldsAction(IDLE_ACCOUNT_CUSTOM_FIELDS, form([])))).toBe(
      'redirect /organization',
    );
    expect(sent).toEqual([]);
  });
});

describe('/organization — the custom-field copy', () => {
  it('ships every sentence in English and Polish', () => {
    const en = account['en-US'] as Record<string, string>;
    const pl = account['pl-PL'] as Record<string, string>;
    const keys = Object.keys(en).filter((key) => key.startsWith('account.organization.customFields.'));
    expect(keys.length).toBeGreaterThanOrEqual(8);
    for (const key of keys) expect(pl[key], key).toBeTruthy();
  });
});
