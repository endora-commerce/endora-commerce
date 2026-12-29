import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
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
 *   whose facts each save on their own, each slot field is edited like a fact
 *   and its own *Save* sends its one value as the edit's `extensions`;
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

  it('wires the pickers: the organization picker, which core requires, says so to assistive technology', async () => {
    renderCreate({ present: [] });
    const organization = await screen.findByRole('combobox', { name: en('opportunity.field.organization') });
    expect(organization).toHaveAttribute('aria-required', 'true');
    expect(organization).toHaveAccessibleDescription(en('opportunity.field.organizationHint'));
  });

  it('runs the host checks and the deployment’s rules together, and focuses the first field in error', async () => {
    renderCreate({ present: [], forms: formOf(OPPORTUNITY_FORMS.create, { title: { validation: { maxLength: 5 } } }) });
    const title = await screen.findByLabelText(en('opportunity.field.title'), { exact: false });
    // The title breaks the deployment's cap; the currency is missing (a host check).
    fireEvent.change(title, { target: { value: 'Fleet renewal' } });
    await submit();
    await waitFor(() => expect(title).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getByLabelText(en('opportunity.field.currency'), { exact: false })).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('focuses the page’s message when a refusal names no field, in a region mounted from the start', async () => {
    const region = (): HTMLElement => document.getElementById('crm-create-message')!;
    postSpy.mockRejectedValue(
      new RealApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'The workflow has no start status.', requestId: 'r' } } as never),
    );
    renderCreate({ present: [] });
    await screen.findByLabelText(en('opportunity.field.title'), { exact: false });
    expect(region()).toBeEmptyDOMElement();
    expect(region()).toHaveAttribute('tabindex', '-1');
    await fillCreate();
    await submit();
    await waitFor(() => expect(region()).toHaveTextContent('The workflow has no start status.'));
    await waitFor(() => expect(document.activeElement).toBe(region()));
    // One live region: the message's Alert inside it carries no role of its own.
    expect(within(region()).queryByRole('alert')).toBeNull();
  });

  it('keeps the empty message region in the accessibility tree (sr-only, never display: none)', async () => {
    renderCreate({ present: [] });
    await screen.findByLabelText(en('opportunity.field.title'), { exact: false });
    const region = document.getElementById('crm-create-message')!;
    expect(region.className).toMatch(/\bempty:sr-only\b/u);
    expect(region.className).not.toMatch(/\bempty:hidden\b/u);
  });

  it('names the tags with a help tip an override gives, describes the picker with it, and honours its placeholder', async () => {
    const base = getSpy.getMockImplementation()!;
    getSpy.mockImplementation((path: string) =>
      path === '/api/v1/admin/crm/tags' ? Promise.resolve({ data: [{ id: '00000000-0000-4000-8000-0000000000e9', name: 'Fleet', color: '#000000' }] }) : base(path),
    );
    renderCreate({
      present: [],
      forms: formOf(OPPORTUNITY_FORMS.create, {
        tagIds: { help: { source: 'operator', text: { en: 'Pick the campaign.' } }, placeholder: { source: 'operator', text: { en: 'Campaigns' } } },
      }),
    });
    expect(await screen.findByRole('button', { name: new RegExp(`More information.*${en('tags.section')}`) })).toBeInTheDocument();
    const picker = screen.getByRole('button', { name: en('tags.section') });
    expect(picker).toHaveAccessibleDescription('Pick the campaign.');
    await waitFor(() => expect(picker).toHaveTextContent('Campaigns'));
  });
});

describe('the Opportunity screen — the declared form opportunity.edit', () => {
  const renderDetail = (options: { present: readonly string[]; forms?: EffectiveFormsResponse }): void =>
    renderAt(`/crm/opportunities/${OPPORTUNITY_ID}`, '/crm/opportunities/:id', <OpportunityDetail />, options);

  const slotPencil = (): Promise<HTMLElement> => screen.findByRole('button', { name: core('common.inlineEdit.edit', { field: 'ERP deal number' }) });
  const saveSlot = (): Promise<void> => userEvent.click(screen.getByRole('button', { name: core('common.action.save') }));

  it('reads the Opportunity with the slot module’s extensions and shows its stored value, read-only with Edit, beside the deadline', async () => {
    renderDetail({ present: ['acme_erp'] });
    const pencil = await slotPencil();
    // Display mode is text, as a fact's is, never a read-only control (§3.1).
    expect(await screen.findByText('E-0')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('E-0')).toBeNull();
    expect(getSpy).toHaveBeenCalledWith(`${DETAIL_PATH}?extensions=acme_erp`);
    const deadline = screen.getByRole('button', { name: core('common.inlineEdit.edit', { field: en('opportunity.field.expectedCloseDate') }) });
    expect(deadline.compareDocumentPosition(pencil) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('reads the Opportunity as it always did with no slot module present', async () => {
    renderDetail({ present: [] });
    await screen.findByRole('heading', { level: 1, name: /Fleet renewal/ });
    expect(getSpy).toHaveBeenCalledWith(DETAIL_PATH);
    expect(screen.queryByRole('button', { name: core('common.inlineEdit.edit', { field: 'ERP deal number' }) })).toBeNull();
  });

  it('saves one slot value inline, as the edit’s extensions alone under the version on screen, and shows the saved value from the answer (D-300.59)', async () => {
    patchSpy.mockImplementation(async () => ({ data: { ...current, version: current.version + 1, extensions: { acme_erp: { erpCode: 'E-1' } } } }));
    renderDetail({ present: ['acme_erp'] });
    await userEvent.click(await slotPencil());
    fireEvent.change(await screen.findByLabelText('ERP deal number'), { target: { value: 'E-1' } });
    await saveSlot();
    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect(patchSpy).toHaveBeenCalledWith(
      `${DETAIL_PATH}?extensions=acme_erp`,
      { extensions: { acme_erp: { erpCode: 'E-1' } } },
      { headers: { 'If-Match': `"${current.version}"` } },
    );
    expect(await slotPencil()).toBeInTheDocument();
    expect(await screen.findByText('E-1')).toBeInTheDocument();
  });

  it('says a refused slot value as the inline error at the slot field, and keeps the draft', async () => {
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
    await userEvent.click(await slotPencil());
    fireEvent.change(await screen.findByLabelText('ERP deal number'), { target: { value: 'bad' } });
    await saveSlot();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Use the ERP format.'));
    expect(screen.getByLabelText('ERP deal number')).toHaveValue('bad');
    expect(screen.getByLabelText('ERP deal number')).toHaveAttribute('aria-invalid', 'true');
  });

  it('keeps the draft through a 409, and shows the other writer’s value once the draft is let go', async () => {
    patchSpy.mockRejectedValue(new RealApiError(409, { error: { code: 'VERSION_CONFLICT', message: 'Changed meanwhile.', requestId: 'r' } } as never));
    renderDetail({ present: ['acme_erp'] });
    await userEvent.click(await slotPencil());
    // Somebody else saves meanwhile: the re-read answers their value.
    const base = getSpy.getMockImplementation()!;
    getSpy.mockImplementation((path: string) =>
      path === `${DETAIL_PATH}?extensions=acme_erp`
        ? Promise.resolve({ data: { ...current, version: current.version + 1, extensions: { acme_erp: { erpCode: 'E-9' } } } })
        : base(path),
    );
    fireEvent.change(await screen.findByLabelText('ERP deal number'), { target: { value: 'E-2' } });
    await saveSlot();
    expect(await screen.findByRole('alert')).toHaveTextContent(en('inlineEdit.conflict'));
    expect(screen.getByLabelText('ERP deal number')).toHaveValue('E-2');
    await userEvent.click(screen.getByRole('button', { name: core('common.action.cancel') }));
    expect(await screen.findByText('E-9')).toBeInTheDocument();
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

  it('puts an override’s help behind a tip beside the fact, describing its Edit button and its control (D-300.59)', async () => {
    renderDetail({
      present: [],
      forms: formOf(OPPORTUNITY_FORMS.edit, {
        expectedCloseDate: { help: { source: 'operator', text: { en: 'When the customer decides.' } } },
        assignedAdminUserId: { help: { source: 'operator', text: { en: 'Who answers the phone.' } } },
        manualValue: { help: { source: 'operator', text: { en: 'Net of VAT.' } } },
      }),
    });
    const deadline = await screen.findByRole('button', { name: core('common.inlineEdit.edit', { field: en('opportunity.field.expectedCloseDate') }) });
    expect(deadline).toHaveAccessibleDescription('When the customer decides.');
    // The help sits behind a tip beside the label, as a form field's does.
    expect(screen.getByRole('button', { name: new RegExp(`More information.*${en('opportunity.field.expectedCloseDate')}`) })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: core('common.inlineEdit.edit', { field: en('assignment.label') }) })).toHaveAccessibleDescription('Who answers the phone.');
    expect(screen.getByRole('button', { name: core('common.inlineEdit.edit', { field: en('value.title') }) })).toHaveAccessibleDescription('Net of VAT.');
    await userEvent.click(deadline);
    // The kit's DateInput (#1881): the help first, then the format the date is typed in.
    const control = await screen.findByRole('textbox', { name: en('opportunity.field.expectedCloseDate') });
    expect(control).toHaveAccessibleDescription('When the customer decides. Format: MM/DD/YYYY');
  });

  it('asks nothing before the page is left with an inline slot draft, as with every fact (§3.1)', async () => {
    renderDetail({ present: ['acme_erp'] });
    const unload = (): boolean => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await userEvent.click(await slotPencil());
    fireEvent.change(await screen.findByLabelText('ERP deal number'), { target: { value: 'E-1' } });
    expect(unload()).toBe(false);
  });

  it('says a slot change discarded with its module in the sidebar, outside the slot that left', async () => {
    patchSpy.mockRejectedValue(
      new RealApiError(422, { error: { code: 'COMMAND_EXTENSION_UNCLAIMED', message: 'No module claims it.', requestId: 'r', details: [{ path: 'extensions.acme_erp', issue: 'x' }] } } as never),
    );
    renderDetail({ present: ['acme_erp'] });
    await userEvent.click(await slotPencil());
    fireEvent.change(await screen.findByLabelText('ERP deal number'), { target: { value: 'E-1' } });
    await saveSlot();
    const sentence = core('saveSession.notice.moduleOff', { label: 'ERP deal number' });
    await waitFor(() => expect(screen.getAllByText(sentence).length).toBeGreaterThanOrEqual(2));
  });

  it('opens the Overview tab when a slot save’s refusal names the description', async () => {
    patchSpy.mockRejectedValue(refusal('description', 'Say what the deal is.'));
    renderAt(`/crm/opportunities/${OPPORTUNITY_ID}?tab=links`, '/crm/opportunities/:id', <OpportunityDetail />, { present: ['acme_erp'] });
    await userEvent.click(await slotPencil());
    fireEvent.change(await screen.findByLabelText('ERP deal number'), { target: { value: 'E-1' } });
    await saveSlot();
    await waitFor(() => expect(screen.getByRole('tab', { name: new RegExp(en('opportunity.tabs.overview')) })).toHaveAttribute('aria-selected', 'true'));
  });

  it('puts an override’s help on the tags behind a help tip beside their heading, describing the group (T136)', async () => {
    renderDetail({ present: [], forms: formOf(OPPORTUNITY_FORMS.edit, { tagIds: { help: { source: 'operator', text: { en: 'Campaign tags only.' } } } }) });
    const tip = await screen.findByRole('button', { name: new RegExp(`More information.*${en('tags.section')}`) });
    expect(tip).toBeInTheDocument();
    expect(screen.getByRole('group', { name: en('tags.section') })).toHaveAccessibleDescription('Campaign tags only.');
    expect(screen.getByText('Campaign tags only.')).toHaveClass('sr-only');
  });

  it('shows a slot as loading, with no Edit, until the Opportunity is read with its slot values (T136)', async () => {
    const base = getSpy.getMockImplementation()!;
    getSpy.mockImplementation((path: string) => (path === `${DETAIL_PATH}?extensions=acme_erp` ? new Promise(() => undefined) : base(path)));
    renderDetail({ present: ['acme_erp'] });
    await screen.findByRole('heading', { level: 1, name: /Fleet renewal/ });
    await waitFor(() => expect(screen.getByText('ERP deal number').closest('[aria-busy="true"]')).not.toBeNull());
    expect(screen.queryByRole('button', { name: core('common.inlineEdit.edit', { field: 'ERP deal number' }) })).toBeNull();
  });

  it('says the slot values could not be read, offers Retry, and leaves nothing loading or editable (T136 round 3)', async () => {
    const base = getSpy.getMockImplementation()!;
    let failing = true;
    getSpy.mockImplementation((path: string) =>
      path === `${DETAIL_PATH}?extensions=acme_erp` && failing ? Promise.reject(new Error('network down')) : base(path),
    );
    renderDetail({ present: ['acme_erp'] });
    expect(await screen.findByText(core('common.inlineEdit.loadFailed'))).toBeInTheDocument();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(screen.queryByRole('button', { name: core('common.inlineEdit.edit', { field: 'ERP deal number' }) })).toBeNull();
    const retry = screen.getByRole('button', { name: core('common.action.retry') });
    failing = false;
    await userEvent.click(retry);
    expect(await slotPencil()).toBeInTheDocument();
    expect(screen.getByText('E-0')).toBeInTheDocument();
  });

  it('hides a fact an override hides, keeping the group and its read-only facts', async () => {
    renderDetail({ present: [], forms: formOf(OPPORTUNITY_FORMS.edit, { customerAccountId: { hidden: true } }) });
    await screen.findByRole('heading', { level: 1, name: /Fleet renewal/ });
    expect(screen.queryByRole('button', { name: core('common.inlineEdit.edit', { field: en('opportunity.field.contact') }) })).toBeNull();
    expect(screen.getByText(en('opportunity.field.organization'))).toBeInTheDocument();
  });
});
