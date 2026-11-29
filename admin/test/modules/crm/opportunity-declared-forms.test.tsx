import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  OPPORTUNITY_FORMS,
  type AdminFieldContribution,
  type EffectiveField,
  type EffectiveFormsResponse,
  type FieldSlotProps,
} from '@endora-commerce/contracts';
import { ApiError, EffectiveFormsProvider } from '@endora-commerce/admin-kit/lib';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { Input } from '@endora-commerce/admin-kit/ui';
import { adminSession, modulePresence, renderWithSession } from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';
import { OPPORTUNITY_ID, ORDER_STATUS_GRAPH, ORGANIZATION_ID, core, crmLookupResponse, detail, en } from './crm-fixtures';

/**
 * `specs/193-admin-form-extensions/` WP-E4 (T050, T051; FR-013, FR-016,
 * FR-080; SC-001, SC-006) — the opportunity forms render through the admin
 * kit's declared form, so what a deployment adds reaches them with no edit
 * under `packages/modules/crm/`:
 *
 * - a module's slot field renders at its anchor, and its value travels in the
 *   create's one `POST` as `extensions.<moduleId>`; on the Opportunity screen,
 *   whose facts each save on their own, the slot values are saved by their own
 *   *Save added fields*, as the edit's `extensions`;
 * - the detail read asks for exactly the modules whose slots it renders;
 * - an effective override relabels or locks a fact, and a hidden field is not
 *   sent;
 * - a refusal is said at the field it names, which takes the focus.
 *
 * That the screens are otherwise unchanged is the existing CRM admin tests,
 * run unedited.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const patchSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: (...args: unknown[]) => patchSpy(...args),
      delete: vi.fn(),
    },
  };
});

const { ApiError: RealApiError } = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
const { OpportunityCreatePage } = await import('../../../../packages/modules/crm/src/admin/pages/OpportunityCreatePage');
const { OpportunityDetail } = await import('../../../../packages/modules/crm/src/admin/pages/OpportunityDetail');

const read = (path: string): Record<string, string> => JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const bundle = {
  crm: read('../packages/modules/crm/i18n/en.json'),
  core: read('../packages/modules/_i18n/i18n/en.json'),
  _lifecycle: read('../packages/platform/src/lifecycle/i18n/en.json'),
  acme_erp: { 'slot.erpCode': 'ERP deal number' },
};

const DETAIL_PATH = `/api/v1/admin/crm/opportunities/${OPPORTUNITY_ID}`;
const CREATED = '00000000-0000-4000-8000-0000000000b9';

function ErpCode(props: FieldSlotProps<string>): ReactNode {
  return <Input {...props.control} value={props.value ?? ''} readOnly={props.readOnly} onChange={(event): void => props.onChange(event.target.value)} />;
}

/** `acme_erp`'s slot: after the title on the create form, after the expected close date on the edit form. */
const SLOTS: AdminFieldContribution[] = [
  {
    fieldSet: 'opportunity',
    forms: [OPPORTUNITY_FORMS.create.id],
    key: 'erpCode',
    type: 'string',
    anchor: { field: 'title', position: 'after' },
    weight: 0,
    labelKey: 'slot.erpCode',
    component: () => Promise.resolve({ default: ErpCode }),
  },
  {
    fieldSet: 'opportunity',
    forms: [OPPORTUNITY_FORMS.edit.id],
    key: 'erpCode',
    type: 'string',
    anchor: { field: 'expectedCloseDate', position: 'after' },
    weight: 0,
    labelKey: 'slot.erpCode',
    component: () => Promise.resolve({ default: ErpCode }),
  },
];
const CONTRIBUTIONS = [{ moduleId: 'acme_erp', contributions: { fields: SLOTS } }] as never;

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

/** Every field of a form in its declared place, with `extra` applied to the named ones. */
function formOf(form: (typeof OPPORTUNITY_FORMS)[keyof typeof OPPORTUNITY_FORMS], extra: Record<string, Partial<EffectiveField>>): EffectiveFormsResponse {
  let order = 0;
  return {
    forms: [
      {
        id: form.id,
        fieldSet: 'opportunity',
        fields: form.sections.flatMap((section) => section.keys.map((key) => field(key, section.key, order++, extra[key] ?? {}))),
      },
    ],
  };
}

const refusal = (path: string, message: string): ApiError =>
  new RealApiError(422, {
    error: { code: 'FIELD_RULE_VIOLATION', message: 'One or more fields break a rule.', requestId: 'r', details: [{ path, code: 'pattern', message }] },
  } as never) as ApiError;

let current = detail();

beforeEach(() => {
  for (const spy of [getSpy, postSpy, patchSpy]) spy.mockReset();
  current = detail();
  getSpy.mockImplementation((path: string) => {
    if (path === `${DETAIL_PATH}?extensions=acme_erp`) return Promise.resolve({ data: { ...current, extensions: { acme_erp: { erpCode: 'E-0' } } } });
    if (path === DETAIL_PATH) return Promise.resolve({ data: current });
    if (path === '/api/v1/admin/orders/statuses') return Promise.resolve({ data: ORDER_STATUS_GRAPH });
    const lookup = crmLookupResponse(path);
    if (lookup) return lookup;
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
  postSpy.mockResolvedValue({ data: detail({ id: CREATED }) });
  patchSpy.mockImplementation(async () => ({ data: { ...current, version: current.version + 1 } }));
});
afterEach(() => cleanup());

function renderAt(path: string, pattern: string, page: ReactNode, options: { present: readonly string[]; forms?: EffectiveFormsResponse }): void {
  renderWithSession(
    <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
      <MemoryRouter initialEntries={[path]}>
        <EffectiveFormsProvider initial={options.forms ?? { forms: [] }}>
          <Routes>
            <Route path={pattern} element={page} />
            <Route path="/crm/opportunities/:id" element={<p>opened</p>} />
          </Routes>
        </EffectiveFormsProvider>
      </MemoryRouter>
    </AppLanguageContext.Provider>,
    {
      session: adminSession({ permissions: ['crm:read', 'crm:write', 'crm:configure', 'orders:read'] }),
      presence: modulePresence({ present: ['crm', 'orders', 'organizations', 'sales_channels', ...options.present] }),
      contributions: CONTRIBUTIONS,
      bundle,
    },
  );
}

const renderCreate = (options: { present: readonly string[]; forms?: EffectiveFormsResponse }): void =>
  renderAt(`/crm/opportunities/new?organizationId=${ORGANIZATION_ID}`, '/crm/opportunities/new', <OpportunityCreatePage />, options);

async function fillCreate(title = en('opportunity.field.title')): Promise<void> {
  fireEvent.change(screen.getByLabelText(title, { exact: false }), { target: { value: 'Fleet renewal' } });
  const currency = screen.getByLabelText(en('opportunity.field.currency'), { exact: false });
  await waitFor(() => expect(currency.querySelectorAll('option').length).toBeGreaterThan(1));
  fireEvent.change(currency, { target: { value: 'PLN' } });
}

const submit = (): Promise<void> => userEvent.click(screen.getByRole('button', { name: en('opportunity.create.submit') }));

describe('New opportunity — the declared form opportunity.create', () => {
  it('renders a present module’s slot after the title and sends its value as extensions in the one POST', async () => {
    renderCreate({ present: ['acme_erp'] });
    const erp = await screen.findByLabelText('ERP deal number');
    const title = screen.getByLabelText(en('opportunity.field.title'), { exact: false });
    expect(title.compareDocumentPosition(erp) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await fillCreate();
    fireEvent.change(erp, { target: { value: 'E-1' } });
    await submit();
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/crm/opportunities', {
      title: 'Fleet renewal',
      organizationId: ORGANIZATION_ID,
      currency: 'PLN',
      extensions: { acme_erp: { erpCode: 'E-1' } },
    });
    await expectNoAxeViolations(document.body);
  });

  it('renders no slot and sends no extensions while the module is switched off', async () => {
    renderCreate({ present: [] });
    await screen.findByLabelText(en('opportunity.field.title'), { exact: false });
    expect(screen.queryByLabelText('ERP deal number')).toBeNull();
    await fillCreate();
    await submit();
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    expect(postSpy.mock.calls[0]![1]).not.toHaveProperty('extensions');
  });

  it('applies the effective overrides: the operator’s label, and a hidden field that is not shown or sent', async () => {
    renderCreate({
      present: [],
      forms: formOf(OPPORTUNITY_FORMS.create, {
        title: { label: { source: 'operator', text: { en: 'Deal name' } }, operatorKinds: ['label'] },
        expectedCloseDate: { hidden: true },
      }),
    });
    expect(await screen.findByLabelText('Deal name', { exact: false })).toBeInTheDocument();
    expect(screen.queryByLabelText(en('opportunity.field.expectedCloseDate'))).toBeNull();
    await fillCreate('Deal name');
    await submit();
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    expect(postSpy.mock.calls[0]![1]).not.toHaveProperty('expectedCloseDate');
  });

  it('holds a tightened rule before the round trip, and focuses the field it names', async () => {
    renderCreate({ present: [], forms: formOf(OPPORTUNITY_FORMS.create, { title: { validation: { maxLength: 5 } } }) });
    await fillCreate();
    await submit();
    const title = screen.getByLabelText(en('opportunity.field.title'), { exact: false });
    await waitFor(() => expect(title).toHaveAttribute('aria-invalid', 'true'));
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('says a refused create at the field it names, and focuses it', async () => {
    postSpy.mockRejectedValue(refusal('title', 'Deal names start with the region code.'));
    renderCreate({ present: [] });
    await fillCreate();
    await submit();
    const title = screen.getByLabelText(en('opportunity.field.title'), { exact: false });
    await waitFor(() => expect(title).toHaveAttribute('aria-invalid', 'true'));
    expect(title).toHaveAccessibleDescription(/Deal names start with the region code\./u);
    await waitFor(() => expect(document.activeElement).toBe(title));
  });

  it('wires the pickers: an override that requires the contact person marks its combobox', async () => {
    renderCreate({ present: [], forms: formOf(OPPORTUNITY_FORMS.create, { customerAccountId: { validation: { required: true } } }) });
    const contact = await screen.findByRole('combobox', { name: en('opportunity.field.contact') });
    expect(contact).toHaveAttribute('aria-required', 'true');
    expect(contact).toHaveAccessibleDescription(en('opportunity.field.contactHint'));
  });
});

describe('the Opportunity screen — the declared form opportunity.edit', () => {
  const renderDetail = (options: { present: readonly string[]; forms?: EffectiveFormsResponse }): void =>
    renderAt(`/crm/opportunities/${OPPORTUNITY_ID}`, '/crm/opportunities/:id', <OpportunityDetail />, options);

  it('reads the Opportunity with the slot module’s extensions and shows its stored value beside the deadline', async () => {
    renderDetail({ present: ['acme_erp'] });
    const erp = await screen.findByLabelText('ERP deal number');
    await waitFor(() => expect((erp as HTMLInputElement).value).toBe('E-0'));
    expect(getSpy).toHaveBeenCalledWith(`${DETAIL_PATH}?extensions=acme_erp`);
    const deadline = screen.getByRole('button', { name: core('common.inlineEdit.edit', { field: en('opportunity.field.expectedCloseDate') }) });
    expect(deadline.compareDocumentPosition(erp) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('reads the Opportunity as it always did with no slot module present, and offers no slot Save', async () => {
    renderDetail({ present: [] });
    await screen.findByRole('heading', { level: 1, name: /Fleet renewal/ });
    expect(getSpy).toHaveBeenCalledWith(DETAIL_PATH);
    expect(screen.queryByLabelText('ERP deal number')).toBeNull();
    expect(screen.queryByRole('button', { name: en('opportunity.extensions.save') })).toBeNull();
  });

  it('saves a changed slot value alone, as the edit’s extensions under the version on screen, and reads it again', async () => {
    renderDetail({ present: ['acme_erp'] });
    const erp = await screen.findByLabelText('ERP deal number');
    await waitFor(() => expect((erp as HTMLInputElement).value).toBe('E-0'));
    expect(screen.queryByRole('button', { name: en('opportunity.extensions.save') })).toBeNull();
    fireEvent.change(erp, { target: { value: 'E-1' } });
    await userEvent.click(await screen.findByRole('button', { name: en('opportunity.extensions.save') }));
    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect(patchSpy).toHaveBeenCalledWith(DETAIL_PATH, { extensions: { acme_erp: { erpCode: 'E-1' } } }, { headers: { 'If-Match': `"${current.version}"` } });
    expect(await screen.findByText(en('opportunity.extensions.saved'))).toBeInTheDocument();
    expect(getSpy.mock.calls.filter(([url]) => url === `${DETAIL_PATH}?extensions=acme_erp`).length).toBeGreaterThan(1);
  });

  it('says a refused slot value at the slot field, and focuses it', async () => {
    patchSpy.mockRejectedValue(
      new RealApiError(422, {
        error: {
          code: 'FIELD_SLOT_INPUT_INVALID',
          message: 'A field added by a module is not valid.',
          requestId: 'r',
          details: [{ path: 'extensions.acme_erp.erpCode', issue: 'Use the ERP format.', message: 'Use the ERP format.' }],
        },
      } as never),
    );
    renderDetail({ present: ['acme_erp'] });
    const erp = await screen.findByLabelText('ERP deal number');
    await waitFor(() => expect((erp as HTMLInputElement).value).toBe('E-0'));
    fireEvent.change(erp, { target: { value: 'bad' } });
    await userEvent.click(await screen.findByRole('button', { name: en('opportunity.extensions.save') }));
    await waitFor(() => expect(screen.getByLabelText('ERP deal number')).toHaveAttribute('aria-invalid', 'true'));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('ERP deal number')));
  });

  it('applies an override’s label to a fact and locks a read-only one', async () => {
    renderDetail({
      present: [],
      forms: formOf(OPPORTUNITY_FORMS.edit, {
        expectedCloseDate: { label: { source: 'operator', text: { en: 'Decision date' } }, operatorKinds: ['label'] },
        salesChannelId: { readOnly: true },
      }),
    });
    expect(await screen.findByRole('button', { name: core('common.inlineEdit.edit', { field: 'Decision date' }) })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: core('common.inlineEdit.edit', { field: en('opportunity.field.salesChannel') }) })).toBeNull();
    // Only the locked fact lost its pencil.
    expect(screen.getByRole('button', { name: core('common.inlineEdit.edit', { field: en('opportunity.field.contact') }) })).toBeInTheDocument();
  });

  it('hides a fact an override hides, keeping the group and its read-only facts', async () => {
    renderDetail({ present: [], forms: formOf(OPPORTUNITY_FORMS.edit, { customerAccountId: { hidden: true } }) });
    await screen.findByRole('heading', { level: 1, name: /Fleet renewal/ });
    expect(screen.queryByRole('button', { name: core('common.inlineEdit.edit', { field: en('opportunity.field.contact') }) })).toBeNull();
    expect(screen.getByText(en('opportunity.field.organization'))).toBeInTheDocument();
  });
});
