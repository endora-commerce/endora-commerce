import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { CUSTOMER_ACCOUNT_FORMS, type AdminFieldContribution, type FieldSlotProps } from '@endora-commerce/contracts';
import { EffectiveFormsProvider, type ApiError } from '@endora-commerce/admin-kit/lib';
import { Input } from '@endora-commerce/admin-kit/ui';
import { adminSession, modulePresence, renderWithSession } from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';

/**
 * `specs/193-admin-form-extensions/` WP-E3 (T048, T049; FR-013, FR-015,
 * FR-016, FR-080, FR-083; SC-001, SC-006) — the customer page renders the
 * declared form `customer_account.edit`, which `customers` declares over
 * `customer_accounts`' field set, so a module's field reaches it with no edit
 * under `packages/modules/customers/`:
 *
 * - a slot field renders in the form's section, beside the custom fields it
 *   saves with, and the detail read asks for exactly the modules whose slots it
 *   renders;
 * - its value travels in the page's one Save, in the custom-field request it
 *   already makes, as `extensions.<moduleId>`;
 * - a refusal naming the slot is said at the slot, and the summary's "Show"
 *   focuses it.
 *
 * That the page is otherwise unchanged is the existing `CustomerDetail` tests,
 * run unedited (T044's rule for WP-E3).
 */

const getSpy = vi.fn();
const patchSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: (...args: unknown[]) => patchSpy(...args),
      delete: vi.fn(),
    },
  };
});

vi.mock('../../../../packages/modules/customers/src/admin/panels/HistoryPanels', () => ({
  OrdersPanel: () => null,
  QuoteRequestsPanel: () => null,
  CartsPanel: () => null,
}));

const { ApiError: RealApiError } = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
const { CustomerDetail, extensionsKeyNoteUrl } = await import('../../../../packages/modules/customers/src/admin/pages/CustomerDetail');

const read = (path: string): Record<string, string> => JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const en = read('../packages/modules/customers/i18n/en.json');
const core = read('../packages/modules/_i18n/i18n/en.json');
const bundle = {
  customers: en,
  core,
  _lifecycle: read('../packages/platform/src/lifecycle/i18n/en.json'),
  acme_erp: { 'slot.erpCode': 'ERP customer number' },
};

const CUSTOMER_ID = '00000000-0000-4000-8000-0000000000c1';
const DETAIL_URL = `/api/v1/admin/customers/${CUSTOMER_ID}`;
const WITH_SLOTS = `${DETAIL_URL}?extensions=acme_erp`;
const CUSTOM_FIELDS_URL = `${DETAIL_URL}/custom-fields`;

const DEFINITION = {
  id: '00000000-0000-4000-8000-00000000d001',
  entityType: 'customer',
  key: 'loyalty_tier',
  label: { en: 'Loyalty tier' },
  labelDefault: 'Loyalty tier',
  valueType: 'text',
  required: false,
  sortOrder: 0,
  config: {},
  options: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function ErpCode(props: FieldSlotProps<string>): ReactNode {
  return <Input {...props.control} value={props.value ?? ''} readOnly={props.readOnly} onChange={(event): void => props.onChange(event.target.value)} />;
}

/** `acme_erp`'s slot, at the end of the customer page's one declared section. */
const SLOT: AdminFieldContribution = {
  fieldSet: 'customer_account',
  forms: [CUSTOMER_ACCOUNT_FORMS.edit.id],
  key: 'erpCode',
  type: 'string',
  anchor: { section: 'details', position: 'end' },
  weight: 0,
  labelKey: 'slot.erpCode',
  component: () => Promise.resolve({ default: ErpCode }),
};
const CONTRIBUTIONS = [{ moduleId: 'acme_erp', contributions: { fields: [SLOT] } }] as never;

function customer(extensions?: Record<string, unknown>): Record<string, unknown> {
  return {
    id: CUSTOMER_ID,
    email: 'buyer@test.com',
    firstName: 'Bea',
    lastName: 'Uyer',
    organizationId: null,
    organizationName: null,
    customerGroupId: null,
    customerGroupName: null,
    blocked: false,
    deleted: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastLoginAt: null,
    block: null,
    deletion: null,
    customFieldValues: { loyalty_tier: 'gold' },
    ...(extensions === undefined ? {} : { extensions }),
  };
}

beforeEach(() => {
  getSpy.mockReset().mockImplementation(async (url: string) => {
    if (url === WITH_SLOTS) return { data: customer({ acme_erp: { erpCode: 'E-0' } }) };
    if (url === DETAIL_URL) return { data: customer() };
    if (url === '/api/v1/admin/custom-fields/definitions?entityType=customer') return { data: [DEFINITION] };
    if (url === `${DETAIL_URL}/addresses`) return { data: { organization: [], personal: [] } };
    return { data: [], meta: { total: 0, page: 1, pageSize: 20 } };
  });
  patchSpy.mockReset().mockResolvedValue({ data: customer() });
});
afterEach(() => cleanup());

function renderDetail(present: readonly string[]): void {
  renderWithSession(
    <MemoryRouter initialEntries={[`/customers/${CUSTOMER_ID}`]}>
      <EffectiveFormsProvider initial={{ forms: [] }}>
        <Routes>
          <Route path="/customers/:id" element={<CustomerDetail />} />
        </Routes>
      </EffectiveFormsProvider>
    </MemoryRouter>,
    {
      session: adminSession({ permissions: ['*'] }),
      presence: modulePresence({ present: ['customers', 'custom_fields', ...present] }),
      contributions: CONTRIBUTIONS,
      bundle,
    },
  );
}

const saveButton = (): HTMLElement => screen.getByRole('button', { name: /^Save/ });

describe('the customer page — the declared form customer_account.edit', () => {
  it('reads the customer with the slot module’s extensions and shows its stored value in its own section', async () => {
    renderDetail(['acme_erp']);
    const erp = await screen.findByLabelText('ERP customer number');
    await waitFor(() => expect((erp as HTMLInputElement).value).toBe('E-0'));
    expect(getSpy).toHaveBeenCalledWith(WITH_SLOTS);
    expect(getSpy).not.toHaveBeenCalledWith(DETAIL_URL);
    // Saved by the page Save, so not in the account section, which applies at once.
    const details = screen.getByRole('region', { name: en['detail.details.title']! });
    expect(within(details).getByLabelText('ERP customer number')).toBe(erp);
    const account = screen.getByRole('region', { name: new RegExp(en['detail.info.title']!) });
    expect(within(account).queryByLabelText('ERP customer number')).toBeNull();
  });

  it('reads the customer as it always did, and renders no slot, while the module is switched off', async () => {
    renderDetail([]);
    await screen.findByLabelText('Loyalty tier');
    expect(getSpy).toHaveBeenCalledWith(DETAIL_URL);
    expect(screen.queryByLabelText('ERP customer number')).toBeNull();
    expect(screen.queryByRole('region', { name: en['detail.details.title']! })).toBeNull();
  });

  it('counts a changed slot value as a change and writes it in the custom-field request as extensions', async () => {
    renderDetail(['acme_erp']);
    const erp = await screen.findByLabelText('ERP customer number');
    await waitFor(() => expect((erp as HTMLInputElement).value).toBe('E-0'));
    fireEvent.change(erp, { target: { value: 'E-1' } });
    await waitFor(() => expect(saveButton()).toHaveTextContent('Save 1 change'));
    fireEvent.click(saveButton());
    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect(patchSpy).toHaveBeenCalledWith(CUSTOM_FIELDS_URL, { extensions: { acme_erp: { erpCode: 'E-1' } } });
  });

  it('sends a custom-field edit and a slot edit in one request', async () => {
    renderDetail(['acme_erp']);
    const erp = await screen.findByLabelText('ERP customer number');
    await waitFor(() => expect((erp as HTMLInputElement).value).toBe('E-0'));
    fireEvent.change(await screen.findByLabelText('Loyalty tier'), { target: { value: 'silver' } });
    fireEvent.change(erp, { target: { value: 'E-1' } });
    await waitFor(() => expect(saveButton()).toHaveTextContent('Save 2 changes'));
    fireEvent.click(saveButton());
    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect(patchSpy).toHaveBeenCalledWith(CUSTOM_FIELDS_URL, { loyalty_tier: 'silver', extensions: { acme_erp: { erpCode: 'E-1' } } });
  });

  it('says a refusal naming the slot at the slot, and "Show" focuses it', async () => {
    patchSpy.mockRejectedValue(
      new RealApiError(422, {
        error: {
          code: 'FIELD_SLOT_INPUT_INVALID',
          message: 'One or more fields are invalid.',
          requestId: 'r',
          details: [{ path: 'extensions.acme_erp.erpCode', code: 'invalid', message: 'Use the E- prefix.' }],
        },
      } as never) as ApiError,
    );
    renderDetail(['acme_erp']);
    const erp = await screen.findByLabelText('ERP customer number');
    await waitFor(() => expect((erp as HTMLInputElement).value).toBe('E-0'));
    fireEvent.change(erp, { target: { value: 'X-1' } });
    await waitFor(() => expect(saveButton()).toHaveTextContent('Save 1 change'));
    fireEvent.click(saveButton());
    await waitFor(() => expect(screen.getByLabelText('ERP customer number')).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getByLabelText('ERP customer number')).toHaveAccessibleDescription(/Use the E- prefix\./u);
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(core['saveSession.summary.show']!) }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('ERP customer number')));
    // Still staged: the operator corrects it and saves again.
    expect((screen.getByLabelText('ERP customer number') as HTMLInputElement).value).toBe('X-1');
    await expectNoAxeViolations(document.body);
  });

  // `specs/193-admin-form-extensions/` D-300.56 (#2046 review, item 4) — a stored customer field
  // keyed `extensions` takes the key, so the server refuses the slot values. The refusal is said at
  // the slot that was changed, and "Show" focuses it, not the first custom field.
  it('says a taken extensions key at the changed slot, and "Show" focuses it', async () => {
    const message = 'A customer field is keyed “extensions”, so this page cannot save the fields modules add.';
    patchSpy.mockRejectedValue(
      new RealApiError(422, {
        error: { code: 'CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN', message, requestId: 'r', details: { key: 'extensions' } },
      } as never) as ApiError,
    );
    renderDetail(['acme_erp']);
    const erp = await screen.findByLabelText('ERP customer number');
    await waitFor(() => expect((erp as HTMLInputElement).value).toBe('E-0'));
    fireEvent.change(erp, { target: { value: 'E-1' } });
    await waitFor(() => expect(saveButton()).toHaveTextContent('Save 1 change'));
    fireEvent.click(saveButton());
    await waitFor(() => expect(screen.getByLabelText('ERP customer number')).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getByLabelText('ERP customer number')).toHaveAccessibleDescription(expect.stringContaining(message));
    expect(screen.getByLabelText('Loyalty tier')).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(core['saveSession.summary.show']!) }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('ERP customer number')));
  });
});

/**
 * `specs/193-admin-form-extensions/` T138 (D-300.56) — while a stored customer field is keyed
 * `extensions`, the route refuses every slot value (`CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN`). So the
 * page does not offer that save: the slot fields are read-only, and a notice in their section says
 * why and links to the upgrade note that says what to do.
 */
describe('the customer page — a stored customer field keyed extensions (T138)', () => {
  const DEFINITIONS_URL = '/api/v1/admin/custom-fields/definitions?entityType=customer';
  const TAKEN = {
    ...DEFINITION,
    id: '00000000-0000-4000-8000-00000000d002',
    key: 'extensions',
    label: { en: 'Extensions' },
    labelDefault: 'Extensions',
    sortOrder: 1,
  };

  function storeDefinitions(definitions: readonly unknown[]): void {
    const fallback = getSpy.getMockImplementation()!;
    getSpy.mockImplementation(async (url: string) => (url === DEFINITIONS_URL ? { data: definitions } : fallback(url)));
  }

  it('renders the slot fields read-only, with a notice linking to the upgrade note, and offers no save of them', async () => {
    storeDefinitions([DEFINITION, TAKEN]);
    renderDetail(['acme_erp']);
    const erp = await screen.findByLabelText('ERP customer number');
    await waitFor(() => expect((erp as HTMLInputElement).value).toBe('E-0'));
    await waitFor(() => expect(erp).toHaveAttribute('readonly'));
    const details = screen.getByRole('region', { name: en['detail.details.title']! });
    const notice = within(details).getByText(en['detail.details.extensionsKeyTaken']!);
    expect(notice).toBeInTheDocument();
    const link = within(details).getByRole('link', { name: new RegExp(en['detail.details.extensionsKeyTakenLink']!) });
    expect(link).toHaveAttribute(
      'href',
      'https://docs.commerce.endora.software/upgrading-an-instance/0.113.0/#customer-field-extensions-key',
    );
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    // The custom fields stay editable: only the slot values are refused.
    expect(screen.getByLabelText('Loyalty tier')).not.toHaveAttribute('readonly');
    // The definitions are read once, by the page, and handed to the custom-field panel.
    expect(getSpy.mock.calls.filter(([url]) => url === DEFINITIONS_URL)).toHaveLength(1);
    await expectNoAxeViolations(document.body);
  });

  it('changes nothing without such a field: the slot is editable and no notice shows', async () => {
    storeDefinitions([DEFINITION]);
    renderDetail(['acme_erp']);
    const erp = await screen.findByLabelText('ERP customer number');
    await waitFor(() => expect((erp as HTMLInputElement).value).toBe('E-0'));
    await screen.findByLabelText('Loyalty tier');
    expect(erp).not.toHaveAttribute('readonly');
    expect(screen.queryByText(en['detail.details.extensionsKeyTaken']!)).toBeNull();
    expect(screen.queryByRole('link', { name: new RegExp(en['detail.details.extensionsKeyTakenLink']!) })).toBeNull();
    expect(getSpy.mock.calls.filter(([url]) => url === DEFINITIONS_URL)).toHaveLength(1);
  });

  it('links to the upgrade note in the admin’s language, English for any other', () => {
    expect(extensionsKeyNoteUrl('en')).toBe(
      'https://docs.commerce.endora.software/upgrading-an-instance/0.113.0/#customer-field-extensions-key',
    );
    expect(extensionsKeyNoteUrl('pl')).toBe(
      'https://docs.commerce.endora.software/pl/upgrading-an-instance/0.113.0/#customer-field-extensions-key',
    );
    expect(extensionsKeyNoteUrl('pl-PL')).toBe(extensionsKeyNoteUrl('pl'));
    expect(extensionsKeyNoteUrl('de')).toBe(extensionsKeyNoteUrl('en'));
  });
});
