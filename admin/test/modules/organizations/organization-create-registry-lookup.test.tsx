import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  ORGANIZATION_FORMS,
  type AdminRegistryLookupResponse,
  type EffectiveField,
  type EffectiveFormsResponse,
  type OrganizationSalesChannelOptionsResponse,
} from '@endora-commerce/contracts';
import { EffectiveFormsProvider } from '@endora-commerce/admin-kit/lib';
import { adminSession, modulePresence, renderWithSession } from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';

/**
 * *Fetch company data* on *New organization*: the operator asks the public
 * registries by tax ID and the form's name and address are filled — only the
 * fields still empty, never one an override locked — and what happened is said
 * in the status region beside the button. The lookup never creates anything.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { ApiError } = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
const { OrganizationCreate } = await import('../../../../packages/modules/organizations/src/admin/pages/OrganizationCreate');

const read = (path: string): Record<string, string> => JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const en = read('../packages/modules/organizations/i18n/en.json');
const bundle = { organizations: en, core: read('../packages/modules/_i18n/i18n/en.json') };

const LOOKUP_URL = '/api/v1/admin/organizations/registry-lookup';
const RETAIL = '00000000-0000-4000-8000-00000000c001';
const OPTIONS: OrganizationSalesChannelOptionsResponse = {
  data: [{ id: RETAIL, code: 'retail', name: { 'en-US': 'Retail' }, active: true, systemDefault: true }],
};

const FOUND: AdminRegistryLookupResponse = {
  data: {
    status: 'found',
    normalizedTaxId: '5260250995',
    country: 'PL',
    source: 'gus',
    company: {
      name: 'Firma Testowa Sp. z o.o.',
      street: 'ul. Rejestrowa 12/3',
      postalCode: '00-950',
      city: 'Warszawa',
      country: 'PL',
      vatStatus: 'active',
      activityStatus: 'active',
    },
  },
};

function answer(status: AdminRegistryLookupResponse['data']['status']): AdminRegistryLookupResponse {
  return { data: { status, normalizedTaxId: null, country: 'PL', source: null, company: null } };
}

/** A message of the bundle with its placeholders filled. */
function msg(key: string, params: Record<string, string> = {}): string {
  const template = en[key];
  if (template === undefined) throw new Error(`missing key ${key}`);
  return Object.entries(params).reduce((text, [name, value]) => text.replace(`{${name}}`, value), template);
}

const field = (key: string, section: string, order: number, extra: Partial<EffectiveField> = {}): EffectiveField => ({
  key,
  section,
  order,
  readOnly: false,
  hidden: false,
  control: null,
  overriddenBy: [],
  operatorKinds: [],
  ...extra,
});

function renderCreate(forms: EffectiveFormsResponse = { forms: [] }): { container: HTMLElement } {
  return renderWithSession(
    <MemoryRouter initialEntries={['/organizations/new']}>
      <EffectiveFormsProvider initial={forms}>
        <Routes>
          <Route path="/organizations/new" element={<OrganizationCreate />} />
          <Route path="/organizations/:id" element={<p>detail page</p>} />
        </Routes>
      </EffectiveFormsProvider>
    </MemoryRouter>,
    {
      session: adminSession({ permissions: ['customers:manage'] }),
      presence: modulePresence({ present: ['organizations'] }),
      bundle,
    },
  );
}

const input = (label: string): HTMLInputElement => screen.getByLabelText(en[label]!) as HTMLInputElement;
const type = (label: string, value: string): void => {
  fireEvent.change(input(label), { target: { value } });
};
const fetchButton = (): HTMLElement => screen.getByRole('button', { name: msg('create.lookup.button') });
/** The lookup's own status region: the page has others (the declared form's notices). */
const statusRegion = (): HTMLElement => {
  const region = screen.getAllByRole('status').find((element) => element.id === 'org-new-lookup-status');
  if (!region) throw new Error('the lookup status region is not mounted');
  return region;
};

async function ready(): Promise<void> {
  await waitFor(() => expect((screen.getByRole('checkbox', { name: /Retail/ }) as HTMLInputElement).checked).toBe(true));
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  getSpy.mockImplementation(async (url: string) => {
    if (url === '/api/v1/admin/organizations/sales-channel-options') return OPTIONS;
    throw new Error(`unexpected request: ${url}`);
  });
});

describe('Fetch company data', () => {
  it('fills the empty fields from the registry, keeps what was typed and creates nothing', async () => {
    postSpy.mockResolvedValue(FOUND);
    const { container } = renderCreate();
    await ready();
    type('create.field.name', 'Typed Name');
    type('create.field.taxId', '526-025-09-95');
    type('create.field.country', 'pl');

    fireEvent.click(fetchButton());

    await waitFor(() => expect(input('create.field.street').value).toBe('ul. Rejestrowa 12/3'));
    expect(input('create.field.postalCode').value).toBe('00-950');
    expect(input('create.field.city').value).toBe('Warszawa');
    expect(input('create.field.name').value).toBe('Typed Name');
    expect(input('create.field.country').value).toBe('pl');
    expect(input('create.field.taxId').value).toBe('526-025-09-95');
    expect(postSpy.mock.calls).toEqual([[LOOKUP_URL, { taxId: '526-025-09-95', country: 'PL' }]]);
    const status = statusRegion();
    expect(status).toHaveTextContent(msg('create.lookup.found', { source: en['vatValidation.provider.gus_pl']! }));
    expect(status).toHaveTextContent(
      msg('create.lookup.filled', {
        fields: [en['create.field.street'], en['create.field.postalCode'], en['create.field.city']].join(', '),
      }),
    );
    // The country typed agrees with the registry's, so only the name is reported as kept.
    expect(status).toHaveTextContent(msg('create.lookup.kept', { fields: en['create.field.name']! }));
    expect(screen.queryByText('detail page')).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('fills the country from an EU prefix in the tax ID when the country is empty', async () => {
    postSpy.mockResolvedValue({ data: { ...FOUND.data, country: 'DE', source: 'vies', company: { ...FOUND.data.company!, country: 'DE' } } });
    renderCreate();
    await ready();
    type('create.field.taxId', 'DE123456789');

    fireEvent.click(fetchButton());

    await waitFor(() => expect(input('create.field.country').value).toBe('DE'));
    expect(input('create.field.name').value).toBe('Firma Testowa Sp. z o.o.');
    // An EU prefix decides the registry country; the empty field sends nothing invented.
    expect(postSpy.mock.calls).toEqual([[LOOKUP_URL, { taxId: 'DE123456789', country: 'DE' }]]);
  });

  it('asks for the country first when neither the field nor the tax ID names one, and sends nothing', async () => {
    renderCreate();
    await ready();
    type('create.field.taxId', '5260250995');

    fireEvent.click(fetchButton());

    expect(statusRegion()).toHaveTextContent(msg('create.lookup.needCountry'));
    expect(document.activeElement).toBe(input('create.field.country'));
    // The field that took focus is described by the reason, so a screen reader says why.
    expect(input('create.field.country')).toHaveAccessibleDescription(expect.stringContaining(msg('create.lookup.needCountry')));
    expect(postSpy).not.toHaveBeenCalled();
    // Positive control: with the country typed the same click asks the registry.
    postSpy.mockResolvedValue(answer('not_found'));
    type('create.field.country', 'PL');
    fireEvent.click(fetchButton());
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
  });

  it('asks for the tax ID first when it is empty, and sends nothing', async () => {
    renderCreate();
    await ready();

    fireEvent.click(fetchButton());

    expect(statusRegion()).toHaveTextContent(msg('create.lookup.needTaxId'));
    expect(document.activeElement).toBe(input('create.field.taxId'));
    expect(input('create.field.taxId')).toHaveAccessibleDescription(expect.stringContaining(msg('create.lookup.needTaxId')));
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('says the registry lists the company as no longer active', async () => {
    postSpy.mockResolvedValue({ data: { ...FOUND.data, company: { ...FOUND.data.company!, activityStatus: 'ceased' } } });
    renderCreate();
    await ready();
    type('create.field.taxId', '5260250995');
    type('create.field.country', 'PL');

    fireEvent.click(fetchButton());

    await waitFor(() => expect(statusRegion()).toHaveTextContent(msg('create.lookup.ceased')));
    expect(input('create.field.city').value).toBe('Warszawa');
  });

  it.each([
    ['not_found', 'create.lookup.notFound'],
    ['unavailable', 'create.lookup.unavailable'],
    ['invalid_tax_id', 'create.lookup.invalidTaxId'],
    ['unsupported_country', 'create.lookup.unsupportedCountry'],
  ] as const)('says %s and leaves the form as typed', async (status, key) => {
    postSpy.mockResolvedValue(answer(status));
    renderCreate();
    await ready();
    type('create.field.taxId', '5260250995');
    type('create.field.country', 'PL');

    fireEvent.click(fetchButton());

    await waitFor(() => expect(statusRegion()).toHaveTextContent(msg(key)));
    expect(input('create.field.name').value).toBe('');
    expect(input('create.field.street').value).toBe('');
  });

  it('says the ceiling was reached on 429, and another failure as a manual fallback', async () => {
    postSpy.mockRejectedValueOnce(new ApiError(429, { error: { code: 'RATE_LIMITED', message: 'Rate limit exceeded' } }));
    renderCreate();
    await ready();
    type('create.field.taxId', '5260250995');
    type('create.field.country', 'PL');

    fireEvent.click(fetchButton());
    await waitFor(() => expect(statusRegion()).toHaveTextContent(msg('create.lookup.rateLimited')));

    postSpy.mockRejectedValueOnce(new ApiError(500, { error: { code: 'INTERNAL', message: 'boom' } }));
    fireEvent.click(fetchButton());
    await waitFor(() => expect(statusRegion()).toHaveTextContent(msg('create.lookup.error')));
  });

  it('ignores an answer for a tax ID the operator changed while it was on its way', async () => {
    let resolveLookup: (value: AdminRegistryLookupResponse) => void = () => undefined;
    postSpy.mockReturnValue(new Promise<AdminRegistryLookupResponse>((resolveIt) => { resolveLookup = resolveIt; }));
    renderCreate();
    await ready();
    type('create.field.taxId', '5260250995');
    type('create.field.country', 'PL');

    fireEvent.click(fetchButton());
    await waitFor(() => expect(fetchButton()).toHaveAttribute('aria-disabled', 'true'));
    type('create.field.taxId', '7740001454');
    resolveLookup(FOUND);

    await waitFor(() => expect(fetchButton()).not.toHaveAttribute('aria-disabled', 'true'));
    expect(input('create.field.street').value).toBe('');
    expect(statusRegion()).not.toHaveTextContent(msg('create.lookup.found', { source: en['vatValidation.provider.gus_pl']! }));
  });

  it('replaces what an earlier lookup filled when the operator fetches again for another tax ID', async () => {
    const B: AdminRegistryLookupResponse = {
      data: {
        ...FOUND.data,
        normalizedTaxId: '7740001454',
        company: { ...FOUND.data.company!, name: 'Druga Firma S.A.', street: 'ul. Inna 1', postalCode: '87-100', city: null },
      },
    };
    postSpy.mockResolvedValueOnce(FOUND).mockResolvedValueOnce(B);
    renderCreate();
    await ready();
    type('create.field.taxId', '5260250995');
    type('create.field.country', 'PL');
    fireEvent.click(fetchButton());
    await waitFor(() => expect(input('create.field.name').value).toBe('Firma Testowa Sp. z o.o.'));
    // The operator corrects one field by hand: that one is theirs now.
    type('create.field.postalCode', '00-951');

    type('create.field.taxId', '7740001454');
    // An edit of the tax ID retires the note about the previous company.
    expect(statusRegion().textContent).toBe('');
    fireEvent.click(fetchButton());

    await waitFor(() => expect(input('create.field.name').value).toBe('Druga Firma S.A.'));
    expect(input('create.field.street').value).toBe('ul. Inna 1');
    // The first company's city is not left behind when the second registry gives none.
    expect(input('create.field.city').value).toBe('');
    expect(input('create.field.postalCode').value).toBe('00-951');
    expect(statusRegion()).toHaveTextContent(msg('create.lookup.kept', { fields: en['create.field.postalCode']! }));
  });

  it('empties what an earlier fetch filled when a fetch for another tax ID finds nothing, and says so', async () => {
    postSpy.mockResolvedValueOnce(FOUND).mockResolvedValueOnce(answer('not_found'));
    renderCreate();
    await ready();
    type('create.field.taxId', '5260250995');
    type('create.field.country', 'PL');
    fireEvent.click(fetchButton());
    await waitFor(() => expect(input('create.field.name').value).toBe('Firma Testowa Sp. z o.o.'));
    type('create.field.postalCode', '00-951');

    type('create.field.taxId', '7740001454');
    fireEvent.click(fetchButton());

    await waitFor(() => expect(statusRegion()).toHaveTextContent(msg('create.lookup.notFound')));
    expect(input('create.field.name').value).toBe('');
    expect(input('create.field.street').value).toBe('');
    expect(input('create.field.city').value).toBe('');
    // Corrected by hand, and typed by the operator: theirs.
    expect(input('create.field.postalCode').value).toBe('00-951');
    expect(input('create.field.country').value).toBe('PL');
    expect(statusRegion()).toHaveTextContent(
      msg('create.lookup.cleared', { fields: [en['create.field.name'], en['create.field.street'], en['create.field.city']].join(', ') }),
    );
  });

  it('keeps what an earlier fetch filled when the registry does not answer for the same tax ID', async () => {
    postSpy.mockResolvedValueOnce(FOUND).mockResolvedValueOnce(answer('unavailable'));
    renderCreate();
    await ready();
    type('create.field.taxId', '5260250995');
    type('create.field.country', 'PL');
    fireEvent.click(fetchButton());
    await waitFor(() => expect(input('create.field.name').value).toBe('Firma Testowa Sp. z o.o.'));

    fireEvent.click(fetchButton());

    await waitFor(() => expect(statusRegion()).toHaveTextContent(msg('create.lookup.unavailable')));
    expect(input('create.field.name').value).toBe('Firma Testowa Sp. z o.o.');
    expect(statusRegion()).not.toHaveTextContent(msg('create.lookup.cleared', { fields: en['create.field.name']! }));
  });

  it('ties a tax ID the server finds invalid to the tax ID field, and focuses it', async () => {
    postSpy.mockResolvedValue(answer('invalid_tax_id'));
    renderCreate();
    await ready();
    type('create.field.taxId', 'DE1');
    type('create.field.country', 'DE');

    fireEvent.click(fetchButton());

    await waitFor(() => expect(statusRegion()).toHaveTextContent(msg('create.lookup.invalidTaxId')));
    expect(document.activeElement).toBe(input('create.field.taxId'));
    expect(input('create.field.taxId')).toHaveAccessibleDescription(expect.stringContaining(msg('create.lookup.invalidTaxId')));
  });

  it('clears a refusal the server said at a field the fetch then fills', async () => {
    const B: AdminRegistryLookupResponse = {
      data: { ...FOUND.data, normalizedTaxId: '7740001454', company: { ...FOUND.data.company!, name: 'Druga Firma S.A.' } },
    };
    postSpy.mockImplementation(async (url: string, body: { taxId: string }) => {
      if (url === LOOKUP_URL) return body.taxId === '7740001454' ? B : FOUND;
      throw new ApiError(422, { error: { code: 'FIELD_RULE_VIOLATION', message: 'refused', details: [{ path: 'name', issue: 'Name refused by a rule' }] } });
    });
    renderCreate();
    await ready();
    type('create.field.taxId', '5260250995');
    type('create.field.country', 'PL');
    fireEvent.click(fetchButton());
    await waitFor(() => expect(input('create.field.name').value).toBe('Firma Testowa Sp. z o.o.'));
    fireEvent.click(screen.getByRole('button', { name: msg('create.submit') }));
    await screen.findByText('Name refused by a rule');

    type('create.field.taxId', '7740001454');
    fireEvent.click(fetchButton());

    await waitFor(() => expect(input('create.field.name').value).toBe('Druga Firma S.A.'));
    expect(screen.queryByText('Name refused by a rule')).toBeNull();
  });

  it('says the form already holds the data when a repeated fetch changes nothing', async () => {
    postSpy.mockResolvedValue(FOUND);
    renderCreate();
    await ready();
    type('create.field.taxId', '5260250995');
    type('create.field.country', 'PL');
    fireEvent.click(fetchButton());
    await waitFor(() => expect(input('create.field.name').value).toBe('Firma Testowa Sp. z o.o.'));

    fireEvent.click(fetchButton());

    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(statusRegion()).toHaveTextContent(msg('create.lookup.nothingFilled')));
  });

  it('asks the operator to reconcile a tax ID prefix with a different country, and sends nothing', async () => {
    renderCreate();
    await ready();
    type('create.field.taxId', 'PL5260250995');
    type('create.field.country', 'DE');

    fireEvent.click(fetchButton());

    expect(statusRegion()).toHaveTextContent(msg('create.lookup.countryConflict', { prefix: 'PL', country: 'DE' }));
    expect(document.activeElement).toBe(input('create.field.country'));
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('never writes into a field an override made read-only', async () => {
    postSpy.mockResolvedValue(FOUND);
    renderCreate({
      forms: [
        {
          id: ORGANIZATION_FORMS.create.id,
          fieldSet: 'organization',
          fields: [
            field('name', 'identity', 0, { readOnly: true }),
            field('taxId', 'identity', 1),
            field('parentId', 'parent', 2),
            field('registeredAddress', 'address', 3),
            field('status', 'access', 4),
            field('salesChannelIds', 'access', 5),
          ],
        },
      ],
    });
    await ready();
    type('create.field.taxId', '5260250995');
    type('create.field.country', 'PL');

    fireEvent.click(fetchButton());

    await waitFor(() => expect(input('create.field.street').value).toBe('ul. Rejestrowa 12/3'));
    expect(input('create.field.name').value).toBe('');
    expect(statusRegion()).toHaveTextContent(msg('create.lookup.notEditable', { fields: en['create.field.name']! }));
  });

  it('never fills a field an override hides, so the create does not carry registry data unseen', async () => {
    postSpy.mockImplementation(async (url: string) => (url === LOOKUP_URL ? FOUND : { data: { id: 'created' } }));
    renderCreate({
      forms: [
        {
          id: ORGANIZATION_FORMS.create.id,
          fieldSet: 'organization',
          fields: [
            field('name', 'identity', 0),
            field('taxId', 'identity', 1),
            field('parentId', 'parent', 2),
            field('registeredAddress', 'address', 3, { hidden: true }),
            field('status', 'access', 4),
            field('salesChannelIds', 'access', 5),
          ],
        },
      ],
    });
    await ready();
    // The country field is hidden with the address: the prefix names the country.
    type('create.field.taxId', 'PL5260250995');

    fireEvent.click(fetchButton());
    await waitFor(() => expect(input('create.field.name').value).toBe('Firma Testowa Sp. z o.o.'));
    fireEvent.click(screen.getByRole('button', { name: msg('create.submit') }));

    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(2));
    const [url, body] = postSpy.mock.calls[1] as [string, { name: string; registeredAddress: Record<string, string> }];
    expect(url).toBe('/api/v1/admin/organizations');
    expect(body.name).toBe('Firma Testowa Sp. z o.o.');
    expect(body.registeredAddress).toEqual({ street: '', postalCode: '', city: '', country: '' });
  });
});
