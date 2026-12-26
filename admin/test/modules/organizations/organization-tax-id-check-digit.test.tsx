import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { adminSession, renderWithSession } from '../../helpers/render-with-session';

/**
 * Issue #3292 — the operator's tax ID forms check a Polish tax id's last digit with the backend's
 * own rule (`taxIdProblem`) before anything is sent, and say it at the field; the backend's
 * `422 ORGANIZATION_TAX_ID_INVALID` lands on the same field. Another country's id is sent as typed,
 * and *Change tax ID* never questions the stored id. Synthetic ids: `1234567890` fails the check
 * digit, `5260000005` passes.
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

const { OrganizationCreate } = await import('../../../../packages/modules/organizations/src/admin/pages/OrganizationCreate');
const { ChangeTaxIdForm } = await import('../../../../packages/modules/organizations/src/admin/components/ChangeTaxIdForm');
const { ConvertToCompanyForm } = await import(
  '../../../../packages/modules/organizations/src/admin/components/ConvertToCompanyForm'
);

const enPath = resolve(process.cwd(), '../packages/modules/organizations/i18n/en.json');
const en = JSON.parse(readFileSync(enPath, 'utf8')) as Record<string, string>;
const pl = JSON.parse(readFileSync(enPath.replace('en.json', 'pl.json'), 'utf8')) as Record<string, string>;
const coreEn = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/modules/_i18n/i18n/en.json'), 'utf8')) as Record<
  string,
  string
>;
const bundle = { organizations: en, core: coreEn };
const session = adminSession({ permissions: ['customers:manage'] });
const ORG = '00000000-0000-4000-8000-00000000e001';
const CHECKSUM = 'Check the tax ID: the last digit does not match.';

function fill(label: string, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

const invalidRefusal = (field: string): ApiError =>
  new ApiError(422, {
    error: { code: 'ORGANIZATION_TAX_ID_INVALID', message: CHECKSUM, details: { field, problem: 'tax_id_checksum' } },
  } as never);

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  getSpy.mockImplementation(async (url: string) => {
    if (url === '/api/v1/admin/organizations/sales-channel-options') {
      return { data: [{ id: '00000000-0000-4000-8000-00000000c001', code: 'retail', name: { 'en-US': 'Retail' }, active: true, systemDefault: true }] };
    }
    if (url.startsWith('/api/v1/admin/organizations')) return { data: [], meta: { page: 1, pageSize: 20, total: 0 } };
    if (url.startsWith('/api/v1/dictionary')) {
      return {
        data: {
          countries: [
            { code: 'PL', label: 'Poland', alpha3Code: 'POL', numericCode: '616', region: 'europe', subregion: null, dialCode: '+48', isEuMember: true, sortOrder: 1 },
          ],
        },
      };
    }
    throw new Error(`unexpected request: ${url}`);
  });
});

it('has the sentence in both languages', () => {
  expect(en['taxId.error.checksum']).toBe(CHECKSUM);
  expect(pl['taxId.error.checksum']).toBe('Sprawdź numer NIP: ostatnia cyfra się nie zgadza.');
});

describe('New organization', () => {
  function renderCreate() {
    return renderWithSession(
      <MemoryRouter initialEntries={['/organizations/new']}>
        <Routes>
          <Route path="/organizations/new" element={<OrganizationCreate />} />
          <Route path="/organizations/:id" element={<p>detail page</p>} />
        </Routes>
      </MemoryRouter>,
      { session, bundle },
    );
  }
  async function fillAll(taxId: string, country = 'PL'): Promise<void> {
    await waitFor(() => screen.getByRole('checkbox', { name: /Retail/ }));
    fill(en['create.field.name']!, 'Acme Trade');
    fill(en['create.field.taxId']!, taxId);
    fill(en['create.field.street']!, 'ul. Prosta 1');
    fill(en['create.field.postalCode']!, '00-001');
    fill(en['create.field.city']!, 'Warszawa');
    fill(en['create.field.country']!, country);
  }

  it('says a wrong last digit at the tax ID field, focuses it and sends nothing', async () => {
    renderCreate();
    await fillAll('123-456-78-90');
    fireEvent.click(screen.getByRole('button', { name: en['create.submit']! }));
    const taxId = screen.getByLabelText(en['create.field.taxId']!);
    await waitFor(() => expect(taxId).toHaveAccessibleDescription(CHECKSUM));
    expect(taxId).toHaveFocus();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('sends another country’s id as typed', async () => {
    postSpy.mockResolvedValue({ data: { id: ORG } });
    renderCreate();
    await fillAll('1234567890', 'DE');
    fireEvent.click(screen.getByRole('button', { name: en['create.submit']! }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
  });

  it('puts the backend’s refusal on the tax ID field', async () => {
    postSpy.mockRejectedValue(invalidRefusal('taxId'));
    renderCreate();
    await fillAll('5260000005');
    fireEvent.click(screen.getByRole('button', { name: en['create.submit']! }));
    const taxId = screen.getByLabelText(en['create.field.taxId']!);
    await waitFor(() => expect(taxId).toHaveAccessibleDescription(CHECKSUM));
  });
});

describe('Convert to company', () => {
  function renderConvert() {
    return renderWithSession(
      // The app shell provides the language `CountrySelect` labels countries in.
      <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
        <ConvertToCompanyForm organizationId={ORG} defaultCountry="PL" onConverted={vi.fn()} />
      </AppLanguageContext.Provider>,
      { session, bundle },
    );
  }
  function fillAll(taxId: string): void {
    fill(en['convertToCompany.field.name']!, 'Acme');
    fill(en['convertToCompany.field.taxId']!, taxId);
    fill(en['convertToCompany.field.street']!, 'ul. Prosta 1');
    fill(en['convertToCompany.field.postalCode']!, '00-001');
    fill(en['convertToCompany.field.city']!, 'Warszawa');
  }

  it('says a wrong last digit at the tax ID field and sends nothing', async () => {
    renderConvert();
    fillAll('PL 123 456 78 90');
    fireEvent.click(screen.getByRole('button', { name: en['convertToCompany.submit']! }));
    await waitFor(() => expect(screen.getByLabelText(en['convertToCompany.field.taxId']!)).toHaveAccessibleDescription(CHECKSUM));
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('puts the backend’s refusal on the tax ID field', async () => {
    postSpy.mockRejectedValue(invalidRefusal('taxId'));
    renderConvert();
    fillAll('5260000005');
    fireEvent.click(screen.getByRole('button', { name: en['convertToCompany.submit']! }));
    await waitFor(() => expect(screen.getByLabelText(en['convertToCompany.field.taxId']!)).toHaveAccessibleDescription(CHECKSUM));
  });
});

describe('Change tax ID', () => {
  function renderChange(currentTaxId: string | null, registeredCountry = 'PL') {
    return renderWithSession(
      <ChangeTaxIdForm
        organizationId={ORG}
        currentTaxId={currentTaxId}
        registeredCountry={registeredCountry}
        canValidate={false}
        onChanged={vi.fn()}
      />,
      { session, bundle },
    );
  }
  const submit = (): void => {
    fireEvent.click(screen.getByRole('button', { name: en['changeTaxId.submit']! }));
  };

  it('says a wrong last digit of a new id at the field and sends nothing', async () => {
    renderChange('PL5260000005');
    fill(en['changeTaxId.field.taxId']!, '123-456-78-90');
    submit();
    await waitFor(() => expect(screen.getByLabelText(en['changeTaxId.field.taxId']!)).toHaveAccessibleDescription(CHECKSUM));
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('never questions the stored id, however it is written', async () => {
    postSpy.mockResolvedValue({ data: { id: ORG, taxId: 'PL1234567890' }, changed: false, vatValidation: null });
    renderChange('PL1234567890');
    fill(en['changeTaxId.field.taxId']!, '123 456 78 90');
    submit();
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
  });

  it('reads bare digits by the registered country', async () => {
    postSpy.mockResolvedValue({ data: { id: ORG, taxId: '1234567890' }, changed: true, vatValidation: null });
    renderChange('DE999999999', 'DE');
    fill(en['changeTaxId.field.taxId']!, '1234567890');
    submit();
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
  });

  it('puts the backend’s refusal on the field', async () => {
    postSpy.mockRejectedValue(invalidRefusal('taxId'));
    renderChange('PL5260000005');
    fill(en['changeTaxId.field.taxId']!, 'PL5260250995');
    submit();
    await waitFor(() => expect(screen.getByLabelText(en['changeTaxId.field.taxId']!)).toHaveAccessibleDescription(CHECKSUM));
  });
});
