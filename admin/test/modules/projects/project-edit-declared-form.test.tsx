import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  PROJECT_FORMS,
  type AdminFieldContribution,
  type EffectiveField,
  type EffectiveFormsResponse,
  type FieldSlotProps,
  type ProjectDetail as ProjectDetailData,
} from '@endora-commerce/contracts';
import { EffectiveFormsProvider } from '@endora-commerce/admin-kit/lib';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { Input } from '@endora-commerce/admin-kit/ui';
import { setMobileViewport } from '../../setup';
import { adminSession, modulePresence, renderWithSession } from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';
import { PROJECT_ID, ROLES, core, detail, en } from './projects-fixtures';

/**
 * `specs/193-admin-form-extensions/` T143 (WP-E2 follow-up; FR-016, FR-080;
 * D-300.59, D-300.64, D-300.67, R-31.4) — the Project page's *Overview* facts
 * render through the declared form `project.edit`, so what a deployment adds
 * reaches them with no edit under `packages/modules/projects/`:
 *
 * - the description, the start date and who sees the Project are laid out by
 *   the form, each still saved on its own;
 * - a module's slot field is edited like a fact (`field-slots.md` §3.1): its
 *   own *Save* sends its one value as the `PATCH`'s `extensions`, under the
 *   `version` on screen, with `?extensions=` for the rendered modules, and
 *   the answer is put on screen;
 * - on `409 PROJECT_CHANGED` the Project is read again with `?extensions=`,
 *   the newer read is put on screen and the draft is kept with the conflict
 *   sentence — for a slot and for a core fact alike, so the next save goes
 *   through without a page reload.
 *
 * That the tab is otherwise unchanged is the existing Overview tests
 * (`VisibilityControl.test.tsx`, `custom-fields.test.tsx`), run unedited.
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

const { ApiError: RealApiError } = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
const { ProjectDetail } = await import('../../../../packages/modules/projects/src/admin/pages/ProjectDetail');

const read = (path: string): Record<string, string> => JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const bundle = {
  projects: read('../packages/modules/projects/i18n/en.json'),
  core: read('../packages/modules/_i18n/i18n/en.json'),
  _lifecycle: read('../packages/platform/src/lifecycle/i18n/en.json'),
  acme_erp: { 'slot.erpCode': 'ERP project code' },
};

const DETAIL_PATH = `/api/v1/admin/projects/${PROJECT_ID}`;
const WITH_SLOTS = `${DETAIL_PATH}?extensions=acme_erp`;

function TextSlot(props: FieldSlotProps<string>): ReactNode {
  return <Input {...props.control} value={props.value ?? ''} readOnly={props.readOnly} onChange={(event): void => props.onChange(event.target.value)} />;
}

/** `acme_erp`'s slot on the Project page: after the start date. */
const SLOTS: AdminFieldContribution[] = [
  {
    fieldSet: 'project',
    forms: [PROJECT_FORMS.edit.id],
    key: 'erpCode',
    type: 'string',
    anchor: { field: 'startOn', position: 'after' },
    weight: 0,
    labelKey: 'slot.erpCode',
    component: () => Promise.resolve({ default: TextSlot }),
  },
];
const CONTRIBUTIONS = [{ moduleId: 'acme_erp', contributions: { fields: SLOTS } }] as never;

const field = (key: string, order: number, extra: Partial<EffectiveField> = {}): EffectiveField => ({
  key,
  section: 'overview',
  order,
  readOnly: false,
  hidden: false,
  control: null,
  overriddenBy: [],
  operatorKinds: [],
  ...extra,
});

/** `project.edit` in its declared place, with `extra` applied to the named fields. */
function editForm(extra: Record<string, Partial<EffectiveField>>): EffectiveFormsResponse {
  const keys = PROJECT_FORMS.edit.sections.flatMap((section) => [...section.keys]);
  return { forms: [{ id: PROJECT_FORMS.edit.id, fieldSet: 'project', fields: keys.map((key, order) => field(key, order, extra[key] ?? {})) }] };
}

const changed = (): InstanceType<typeof RealApiError> =>
  new RealApiError(409, { error: { code: 'PROJECT_CHANGED', message: 'The project changed since it was read. Reload it and try again.', requestId: 'r' } } as never);

let current: ProjectDetailData;

beforeEach(() => {
  setMobileViewport(false);
  getSpy.mockReset();
  patchSpy.mockReset();
  current = detail();
  getSpy.mockImplementation((path: string) => {
    if (path === WITH_SLOTS) return Promise.resolve({ data: { ...current, extensions: { acme_erp: { erpCode: 'E-0' } } } });
    if (path === DETAIL_PATH) return Promise.resolve({ data: current });
    if (path === '/api/v1/admin/projects/roles') return Promise.resolve({ data: ROLES });
    if (path === '/api/v1/admin/projects/visibility-setting') return Promise.resolve({ data: { setting: 'members' } });
    return Promise.resolve({ data: [] });
  });
  patchSpy.mockImplementation(async () => ({ data: { ...current, version: current.version + 1 } }));
});
afterEach(() => cleanup());

function renderDetail(options: { present: readonly string[]; forms?: EffectiveFormsResponse }): void {
  renderWithSession(
    <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
      <MemoryRouter initialEntries={[`/projects/${PROJECT_ID}`]}>
        <EffectiveFormsProvider initial={options.forms ?? { forms: [] }}>
          <Routes>
            <Route path="/projects/:id" element={<ProjectDetail />} />
          </Routes>
        </EffectiveFormsProvider>
      </MemoryRouter>
    </AppLanguageContext.Provider>,
    {
      session: adminSession({ permissions: ['projects:read', 'projects:write', 'organizations:read', 'admin_users:read'] }),
      presence: modulePresence({ present: ['projects', 'organizations', 'admin_users', ...options.present] }),
      contributions: CONTRIBUTIONS,
      bundle,
    },
  );
}

const pencil = (name: string): Promise<HTMLElement> => screen.findByRole('button', { name: core('common.inlineEdit.edit', { field: name }) });
const slotPencil = (): Promise<HTMLElement> => pencil('ERP project code');
const save = (): Promise<void> => userEvent.click(screen.getByRole('button', { name: core('common.action.save') }));

describe('the Project page — the declared form project.edit', () => {
  it('lays the three facts out in the Overview through the form, in their order', async () => {
    renderDetail({ present: [] });
    const description = await pencil(en('overview.description'));
    const start = screen.getByRole('button', { name: core('common.inlineEdit.edit', { field: en('overview.startOn') }) });
    const visibility = screen.getByRole('button', { name: core('common.inlineEdit.edit', { field: en('visibility.section') }) });
    const section = document.querySelector('[data-declared-section="overview"]');
    expect(section).not.toBeNull();
    for (const button of [description, start, visibility]) expect(section!.contains(button)).toBe(true);
    expect(description.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(start.compareDocumentPosition(visibility) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('reads the Project as it always did with no slot module present', async () => {
    renderDetail({ present: [] });
    await pencil(en('overview.startOn'));
    expect(getSpy).toHaveBeenCalledWith(DETAIL_PATH);
    expect(getSpy).not.toHaveBeenCalledWith(WITH_SLOTS);
    expect(screen.queryByRole('button', { name: core('common.inlineEdit.edit', { field: 'ERP project code' }) })).toBeNull();
  });

  it('reads the Project with the slot module’s extensions and shows its stored value as text, with Edit, after the start date', async () => {
    renderDetail({ present: ['acme_erp'] });
    const erp = await slotPencil();
    expect(await screen.findByText('E-0')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('E-0')).toBeNull();
    expect(getSpy).toHaveBeenCalledWith(WITH_SLOTS);
    const start = screen.getByRole('button', { name: core('common.inlineEdit.edit', { field: en('overview.startOn') }) });
    expect(start.compareDocumentPosition(erp) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('saves one slot value inline, as the PATCH’s extensions under the version on screen, and shows the saved value from the answer', async () => {
    patchSpy.mockImplementation(async () => ({ data: { ...current, version: 4, extensions: { acme_erp: { erpCode: 'E-1' } } } }));
    renderDetail({ present: ['acme_erp'] });
    await userEvent.click(await slotPencil());
    fireEvent.change(await screen.findByLabelText('ERP project code'), { target: { value: 'E-1' } });
    await save();
    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect(patchSpy).toHaveBeenCalledWith(WITH_SLOTS, { extensions: { acme_erp: { erpCode: 'E-1' } }, version: 3 });
    expect(await slotPencil()).toBeInTheDocument();
    expect(await screen.findByText('E-1')).toBeInTheDocument();
  });

  it('keeps the slot values on screen when a core fact’s answer carries them', async () => {
    patchSpy.mockImplementation(async () => ({ data: { ...current, startOn: '2026-12-01', version: 4, extensions: { acme_erp: { erpCode: 'E-0' } } } }));
    renderDetail({ present: ['acme_erp'] });
    await screen.findByText('E-0');
    await userEvent.click(await pencil(en('overview.startOn')));
    fireEvent.change(screen.getByLabelText(en('overview.startOn')), { target: { value: '12/01/2026' } });
    await save();
    await waitFor(() => expect(patchSpy).toHaveBeenCalledWith(WITH_SLOTS, { startOn: '2026-12-01', version: 3 }));
    expect(await screen.findByText('E-0')).toBeInTheDocument();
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
    fireEvent.change(await screen.findByLabelText('ERP project code'), { target: { value: 'bad' } });
    await save();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Use the ERP format.'));
    expect(screen.getByLabelText('ERP project code')).toHaveValue('bad');
    expect(screen.getByLabelText('ERP project code')).toHaveAttribute('aria-invalid', 'true');
  });

  it('after a 409 on a slot save, keeps the draft with the conflict sentence and puts the other writer’s value and version on screen', async () => {
    renderDetail({ present: ['acme_erp'] });
    await userEvent.click(await slotPencil());
    // Somebody else saves meanwhile: the re-read answers their value and the newer version.
    patchSpy.mockRejectedValueOnce(changed());
    current = detail({ version: 4 });
    const base = getSpy.getMockImplementation()!;
    getSpy.mockImplementation((path: string) =>
      path === WITH_SLOTS ? Promise.resolve({ data: { ...current, extensions: { acme_erp: { erpCode: 'E-9' } } } }) : base(path),
    );
    fireEvent.change(await screen.findByLabelText('ERP project code'), { target: { value: 'E-2' } });
    await save();
    expect(await screen.findByRole('alert')).toHaveTextContent(en('inlineEdit.conflict'));
    expect(screen.getByLabelText('ERP project code')).toHaveValue('E-2');
    await waitFor(() => expect(getSpy.mock.calls.filter(([path]) => path === WITH_SLOTS).length).toBeGreaterThanOrEqual(2));

    // Saving again is a deliberate choice, made against the newer version.
    patchSpy.mockImplementation(async () => ({ data: { ...current, version: 5, extensions: { acme_erp: { erpCode: 'E-2' } } } }));
    await save();
    await waitFor(() => expect(patchSpy).toHaveBeenLastCalledWith(WITH_SLOTS, { extensions: { acme_erp: { erpCode: 'E-2' } }, version: 4 }));
    expect(await screen.findByText('E-2')).toBeInTheDocument();
  });

  it('shows the other writer’s slot value once the draft is let go after a 409', async () => {
    patchSpy.mockRejectedValue(changed());
    renderDetail({ present: ['acme_erp'] });
    await userEvent.click(await slotPencil());
    const base = getSpy.getMockImplementation()!;
    getSpy.mockImplementation((path: string) =>
      path === WITH_SLOTS ? Promise.resolve({ data: { ...current, version: 4, extensions: { acme_erp: { erpCode: 'E-9' } } } }) : base(path),
    );
    fireEvent.change(await screen.findByLabelText('ERP project code'), { target: { value: 'E-2' } });
    await save();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(en('inlineEdit.conflict')));
    await userEvent.click(screen.getByRole('button', { name: core('common.action.cancel') }));
    expect(await screen.findByText('E-9')).toBeInTheDocument();
  });

  it('saves a core fact after a 409 without a page reload: the re-read puts the newer version on screen (R-31.4)', async () => {
    renderDetail({ present: [] });
    await userEvent.click(await pencil(en('overview.startOn')));
    patchSpy.mockRejectedValueOnce(changed());
    current = detail({ description: 'Changed by somebody else.', version: 4 });
    fireEvent.change(screen.getByLabelText(en('overview.startOn')), { target: { value: '12/01/2026' } });
    await save();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(en('inlineEdit.conflict')));
    // The draft is kept; the newer read is on screen around it.
    // The kit's DateInput (#1881): the kept draft is shown in the admin UI language.
    expect(screen.getByRole('textbox', { name: en('overview.startOn') })).toHaveValue('12/01/2026');
    expect(await screen.findByText('Changed by somebody else.')).toBeInTheDocument();

    patchSpy.mockImplementation(async () => ({ data: { ...current, startOn: '2026-12-01', version: 5 } }));
    await save();
    await waitFor(() => expect(patchSpy).toHaveBeenLastCalledWith(DETAIL_PATH, { startOn: '2026-12-01', version: 4 }));
    expect(await screen.findByText(core('common.inlineEdit.saved', { field: en('overview.startOn') }))).toBeInTheDocument();
  });

  it('applies an override’s label and help to a fact, locks a read-only one and leaves out a hidden one', async () => {
    renderDetail({
      present: [],
      forms: editForm({
        startOn: { label: { source: 'operator', text: { en: 'Kick-off' } }, help: { source: 'operator', text: { en: 'The day work starts on site.' } }, operatorKinds: ['label', 'help'] },
        visibility: { readOnly: true },
        description: { hidden: true },
      }),
    });
    const start = await pencil('Kick-off');
    expect(start).toHaveAccessibleDescription('The day work starts on site.');
    expect(screen.queryByRole('button', { name: core('common.inlineEdit.edit', { field: en('visibility.section') }) })).toBeNull();
    // Locked, still read: the choice is shown.
    expect(screen.getByText(en('visibility.option.inherit'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: core('common.inlineEdit.edit', { field: en('overview.description') }) })).toBeNull();
    expect(screen.queryByText('Racking and lighting for the new hall.')).toBeNull();
  });

  it('says the slot values could not be read, offers Retry, and leaves nothing editable until they are', async () => {
    let failing = true;
    const base = getSpy.getMockImplementation()!;
    getSpy.mockImplementation((path: string) => (path === WITH_SLOTS && failing ? Promise.reject(new Error('network down')) : base(path)));
    renderDetail({ present: ['acme_erp'] });
    expect(await screen.findByText(core('common.inlineEdit.loadFailed'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: core('common.inlineEdit.edit', { field: 'ERP project code' }) })).toBeNull();
    failing = false;
    await userEvent.click(screen.getByRole('button', { name: core('common.action.retry') }));
    expect(await slotPencil()).toBeInTheDocument();
    expect(screen.getByText('E-0')).toBeInTheDocument();
  });

  it('has no axe violations with a slot in it', async () => {
    renderDetail({ present: ['acme_erp'] });
    await screen.findByText('E-0');
    const panel = screen.getByRole('tabpanel');
    expect(within(panel).getByText('ERP project code')).toBeInTheDocument();
    await expectNoAxeViolations(document.body);
  });
});
