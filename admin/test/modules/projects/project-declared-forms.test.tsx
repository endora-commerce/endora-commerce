import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  PROJECT_FORMS,
  type AdminFieldContribution,
  type EffectiveField,
  type EffectiveFormsResponse,
  type FieldSlotProps,
} from '@endora-commerce/contracts';
import { EffectiveFormsProvider, type ApiError } from '@endora-commerce/admin-kit/lib';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { Input } from '@endora-commerce/admin-kit/ui';
import { setMobileViewport } from '../../setup';
import { adminSession, modulePresence, renderWithSession } from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';

/**
 * `specs/193-admin-form-extensions/` WP-E2 (T046, T047; FR-013, FR-080;
 * SC-001, SC-006) — *New project* renders through the admin kit's declared
 * form `project.create`, so what a deployment adds reaches it with no edit
 * under `packages/modules/projects/`:
 *
 * - a module's slot field renders at its anchor, and its value travels in the
 *   create's one `POST` as `extensions.<moduleId>`;
 * - switched off, the slot is gone and the request is what it was;
 * - an effective override relabels a field, sets its placeholder and
 *   explains it (presentation only, D-300.64);
 * - a slot's refusal is said at the slot field.
 *
 * That the screen is otherwise unchanged is the existing create tests
 * (`ProjectCreate.test.tsx`, `ProjectCreate.from-template.test.tsx`,
 * `references.create-form.test.tsx`), run unedited (T046).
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

const { ApiError: RealApiError } = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
const { ProjectCreate } = await import('../../../../packages/modules/projects/src/admin/pages/ProjectCreate');

const read = (path: string): Record<string, string> => JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const en = read('../packages/modules/projects/i18n/en.json');
const bundle = {
  projects: en,
  core: read('../packages/modules/_i18n/i18n/en.json'),
  _lifecycle: read('../packages/platform/src/lifecycle/i18n/en.json'),
  acme_erp: { 'slot.erpCode': 'ERP project code', 'slot.costCentre': 'Cost centre' },
};
const label = (key: string): string => {
  const text = en[key];
  if (text === undefined) throw new Error(`no projects key ${key}`);
  return text;
};

const CREATED = '00000000-0000-4000-8000-000000193e41';

function TextSlot(props: FieldSlotProps<string>): ReactNode {
  return <Input {...props.control} value={props.value ?? ''} readOnly={props.readOnly} onChange={(event): void => props.onChange(event.target.value)} />;
}

/** `acme_erp`'s slots: one after the title, one at the end of the visibility section. */
const SLOTS: AdminFieldContribution[] = [
  {
    fieldSet: 'project',
    forms: [PROJECT_FORMS.create.id],
    key: 'erpCode',
    type: 'string',
    anchor: { field: 'title', position: 'after' },
    weight: 0,
    labelKey: 'slot.erpCode',
    component: () => Promise.resolve({ default: TextSlot }),
  },
  {
    fieldSet: 'project',
    forms: [PROJECT_FORMS.create.id],
    key: 'costCentre',
    type: 'string',
    anchor: { section: 'visibility', position: 'end' },
    weight: 0,
    labelKey: 'slot.costCentre',
    component: () => Promise.resolve({ default: TextSlot }),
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

/** An operator who relabels the title, gives it a placeholder, and explains the description. */
const OVERRIDDEN: EffectiveFormsResponse = {
  forms: [
    {
      id: PROJECT_FORMS.create.id,
      fieldSet: 'project',
      fields: [
        field('templateId', 'details', 0),
        field('title', 'details', 1, {
          label: { source: 'operator', text: { en: 'Job name' } },
          placeholder: { source: 'operator', text: { en: 'e.g. Showroom fit-out' } },
          operatorKinds: ['label', 'placeholder'],
        }),
        field('organizationIds', 'details', 2),
        field('value', 'details', 3),
        field('startOn', 'details', 4),
        field('description', 'details', 5, {
          help: { source: 'operator', text: { en: 'What the customer asked for, in their words.' } },
          operatorKinds: ['help'],
        }),
        field('visibility', 'visibility', 6),
      ],
    },
  ],
};

function renderCreate(options: { present: readonly string[]; forms?: EffectiveFormsResponse }): void {
  renderWithSession(
    <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
      <MemoryRouter initialEntries={['/projects/new']}>
        <EffectiveFormsProvider initial={options.forms ?? { forms: [] }}>
          <Routes>
            <Route path="/projects/new" element={<ProjectCreate />} />
            <Route path="/projects/:id" element={<p>project page</p>} />
          </Routes>
        </EffectiveFormsProvider>
      </MemoryRouter>
    </AppLanguageContext.Provider>,
    {
      session: adminSession({ permissions: ['projects:read', 'projects:write'] }),
      presence: modulePresence({ present: ['projects', 'organizations', 'admin_users', ...options.present] }),
      contributions: CONTRIBUTIONS,
      bundle,
    },
  );
}

/** A required field's label carries the kit's marker after its text. */
const required = (text: string): RegExp => new RegExp(`^${text}`);
const TITLE = required(label('field.title'));

function fillCore(title: RegExp = TITLE): void {
  fireEvent.change(screen.getByLabelText(title), { target: { value: 'Showroom fit-out' } });
  fireEvent.change(screen.getByLabelText(label('stage.name').replace('{position}', '1')), { target: { value: 'Design' } });
}

const submit = (): void => {
  fireEvent.click(screen.getByRole('button', { name: label('create.submit') }));
};

beforeEach(() => {
  setMobileViewport(false);
  getSpy.mockReset();
  postSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/projects/roles') return Promise.resolve({ data: [] });
    if (path === '/api/v1/admin/projects/templates?active=true') return Promise.resolve({ data: [] });
    if (path === '/api/v1/admin/projects/visibility-setting') return Promise.resolve({ data: { setting: 'members' } });
    return Promise.resolve({ data: [] });
  });
  postSpy.mockResolvedValue({ data: { id: CREATED } });
});
afterEach(() => cleanup());

describe('New project — the declared form project.create', () => {
  it('renders a present module’s slot after the title and sends its value as extensions in the one POST', async () => {
    renderCreate({ present: ['acme_erp'] });
    const erp = await screen.findByLabelText('ERP project code');
    const title = screen.getByLabelText(TITLE);
    expect(title.compareDocumentPosition(erp) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(erp.compareDocumentPosition(screen.getByLabelText(label('field.organizations'))) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fillCore();
    fireEvent.change(erp, { target: { value: 'E-1' } });
    submit();
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    const [url, body] = postSpy.mock.calls[0]! as [string, Record<string, unknown>];
    expect(url).toBe('/api/v1/admin/projects');
    expect(body).toMatchObject({ title: 'Showroom fit-out', organizationIds: [], extensions: { acme_erp: { erpCode: 'E-1' } } });
  });

  it('renders a slot anchored on a section at its end: after the visibility choice', async () => {
    renderCreate({ present: ['acme_erp'] });
    const costCentre = await screen.findByLabelText('Cost centre');
    const radios = screen.getAllByRole('radio');
    expect(radios.length).toBeGreaterThan(0);
    expect(radios.at(-1)!.compareDocumentPosition(costCentre) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('sends only the slot values the operator gave', async () => {
    renderCreate({ present: ['acme_erp'] });
    await screen.findByLabelText('ERP project code');
    fillCore();
    submit();
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    expect(postSpy.mock.calls[0]![1]).not.toHaveProperty('extensions');
  });

  it('renders no slot and sends no extensions while the module is switched off', async () => {
    renderCreate({ present: [] });
    await screen.findByLabelText(TITLE);
    expect(screen.queryByLabelText('ERP project code')).toBeNull();
    expect(screen.queryByLabelText('Cost centre')).toBeNull();
    fillCore();
    submit();
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    expect(postSpy.mock.calls[0]![1]).not.toHaveProperty('extensions');
  });

  it('applies the effective overrides: the operator’s label, placeholder and help, and sends as before', async () => {
    renderCreate({ present: [], forms: OVERRIDDEN });
    const title = await screen.findByLabelText(required('Job name'));
    expect(screen.queryByLabelText(TITLE)).toBeNull();
    expect(title).toHaveAttribute('placeholder', 'e.g. Showroom fit-out');
    expect(screen.getByRole('button', { name: new RegExp(label('field.description')) })).toBeInTheDocument();
    fillCore(required('Job name'));
    submit();
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    expect(postSpy.mock.calls[0]![1]).toMatchObject({ title: 'Showroom fit-out', organizationIds: [] });
  });

  it('places the start date beside the currency and every other field on a row of its own', async () => {
    renderCreate({ present: ['acme_erp'] });
    await screen.findByLabelText('ERP project code');
    const details = document.querySelector('[data-declared-section="details"]')!;
    const cells = [...details.children].filter((child) => child.hasAttribute('data-grid-cell'));
    expect(cells.map((cell) => cell.querySelector('input')?.id ?? cell.id)).toEqual([
      'project-create-amount',
      'project-create-currency',
      'project-create-value-hint',
      'project-create-start',
    ]);
  });

  it('says a slot’s refusal at the slot field, and keeps the form', async () => {
    postSpy.mockRejectedValue(
      new RealApiError(422, {
        error: {
          code: 'FIELD_SLOT_INPUT_INVALID',
          message: 'A field added by a module is not valid.',
          requestId: 'r',
          details: [{ path: 'extensions.acme_erp.erpCode', code: 'too_small', message: 'At least 3 characters.' }],
        },
      } as never) as ApiError,
    );
    renderCreate({ present: ['acme_erp'] });
    const erp = await screen.findByLabelText('ERP project code');
    fillCore();
    fireEvent.change(erp, { target: { value: 'E' } });
    submit();
    expect(await screen.findByText('At least 3 characters.')).toBeInTheDocument();
    expect(erp).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(TITLE)).toHaveValue('Showroom fit-out');
  });

  it('has no axe violations with a slot in it', async () => {
    renderCreate({ present: ['acme_erp'] });
    await screen.findByLabelText('ERP project code');
    await expectNoAxeViolations(document.body);
  });
});
