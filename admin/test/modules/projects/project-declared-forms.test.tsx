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

  it('lays the value and the start date out as two cells in document order, with no dense packing (WCAG 1.3.2, 2.4.3)', async () => {
    renderCreate({ present: ['acme_erp'] });
    await screen.findByLabelText('ERP project code');
    const details = document.querySelector('[data-declared-section="details"]')!;
    expect(details.className).not.toContain('grid-flow-row-dense');
    expect(details.className).not.toContain('dense');
    const cells = [...details.children].filter((child) => child.hasAttribute('data-grid-cell'));
    expect(cells).toHaveLength(2);
    // The value: one two-column cell holding the amount, the currency and the hint below them.
    expect(cells[0]!.className).toContain('md:col-span-2');
    expect([...cells[0]!.querySelectorAll('input')].map((input) => input.id)).toEqual(['project-create-amount', 'project-create-currency']);
    expect(cells[0]!.querySelector('#project-create-value-hint')).not.toBeNull();
    // The start date: a cell of its own, after it.
    expect([...cells[1]!.querySelectorAll('input')].map((input) => input.id)).toEqual(['project-create-start']);
  });

  it('shows the page’s and the form’s errors on the first submit, and focuses the first invalid control in document order', async () => {
    const forms: EffectiveFormsResponse = {
      forms: [{ ...OVERRIDDEN.forms[0]!, fields: OVERRIDDEN.forms[0]!.fields.map((f) => (f.key === 'description' ? { ...f, validation: { required: true } } : { ...f, label: undefined, placeholder: undefined, help: undefined, operatorKinds: [] })) }],
    };
    renderCreate({ present: [], forms });
    const title = await screen.findByLabelText(TITLE);
    fireEvent.change(screen.getByLabelText(label('stage.name').replace('{position}', '1')), { target: { value: 'Design' } });
    submit();
    // Both at once: the title the page requires, and the description a rule requires.
    await waitFor(() => expect(title).toHaveAttribute('aria-invalid', 'true'));
    // The description editor carries its id and `aria-invalid` itself.
    const description = document.getElementById('project-create-description')!;
    await waitFor(() => expect(description).toHaveAttribute('aria-invalid', 'true'));
    expect(document.activeElement).toBe(title);
    expect(postSpy).not.toHaveBeenCalled();

    // With the title given, the first invalid control is the description.
    fireEvent.change(title, { target: { value: 'Showroom fit-out' } });
    submit();
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('project-create-description')));
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('wires each field’s server error to its control, and focuses the first in document order', async () => {
    const details = ['templateId', 'organizationIds', 'startOn', 'description', 'visibility'].map((path) => ({ path, code: 'pattern', message: `Bad ${path}.` }));
    postSpy.mockRejectedValue(
      new RealApiError(422, { error: { code: 'FIELD_RULE_VIOLATION', message: 'One or more fields break a rule.', requestId: 'r', details } } as never) as ApiError,
    );
    renderCreate({ present: [] });
    await screen.findByLabelText(TITLE);
    fillCore();
    submit();
    await screen.findByText('Bad startOn.');
    const describedBy = (element: Element): string[] => (element.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
    const describes = (element: Element, message: string): boolean =>
      describedBy(element).some((id) => document.getElementById(id)?.textContent?.includes(message) === true);

    const template = screen.getByLabelText(label('create.template.label'));
    expect(template).toHaveAttribute('aria-invalid', 'true');
    expect(describes(template, 'Bad templateId.')).toBe(true);
    const start = screen.getByLabelText(label('field.startOn'));
    expect(start).toHaveAttribute('aria-invalid', 'true');
    expect(describes(start, 'Bad startOn.')).toBe(true);
    const organizations = screen.getByRole('combobox', { name: label('field.organizations') });
    expect(organizations).toHaveAttribute('aria-invalid', 'true');
    expect(describes(organizations, 'Bad organizationIds.')).toBe(true);
    const description = document.getElementById('project-create-description')!;
    expect(description).toHaveAttribute('aria-invalid', 'true');
    expect(describes(description, 'Bad description.')).toBe(true);
    const group = screen.getByRole('radiogroup');
    expect(describes(group, 'Bad visibility.')).toBe(true);
    // No hand-rolled error paragraphs left behind for these fields.
    for (const id of ['project-create-start-error', 'project-create-description-error', 'project-create-organizations-error']) {
      expect(document.getElementById(id)).toBeNull();
    }
    await waitFor(() => expect(document.activeElement).toBe(template));
  });

  it('focuses the slot field a server refusal names', async () => {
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
    await waitFor(() => expect(document.activeElement).toBe(erp));
  });

  it('puts a refusal no field claims in a region mounted from the first render, and focuses it', async () => {
    renderCreate({ present: [] });
    const mounted = await screen.findByTestId('project-create-refusal');
    expect(mounted).toHaveAccessibleName(label('create.error.generic'));
    // Focus announces it (the error-summary pattern), so it is no live region.
    expect(mounted).not.toHaveAttribute('aria-live');
    expect(mounted).toHaveAttribute('tabindex', '-1');
    expect(mounted.textContent).toBe('');
    postSpy.mockRejectedValue(
      new RealApiError(422, { error: { code: 'PROJECT_TEMPLATE_NOT_FOUND', message: 'The template is gone.', requestId: 'r' } } as never) as ApiError,
    );
    fillCore();
    submit();
    await waitFor(() => expect(mounted.textContent).toContain('The template is gone.'));
    await waitFor(() => expect(document.activeElement).toBe(mounted));
  });

  it('keeps the refusal region quiet: focus announces it, so it carries no aria-live (GOV.UK error summary)', async () => {
    renderCreate({ present: [] });
    const region = await screen.findByTestId('project-create-refusal');
    // A named group, so a screen reader says what it focused on (VoiceOver reads a role-less div unevenly).
    expect(region).toHaveAttribute('role', 'group');
    expect(screen.getByRole('group', { name: label('create.error.generic') })).toBe(region);
    expect(region).not.toHaveAttribute('aria-live');
    expect(region.className).toContain('empty:sr-only');
    expect(region.className).not.toContain('empty:hidden');
  });

  it('wires a member without a person to its lookup, and focuses it when it is the only error', async () => {
    renderCreate({ present: [] });
    fillCore();
    fireEvent.click(screen.getByRole('button', { name: label('create.members.add') }));
    submit();
    const person = screen.getByRole('combobox', { name: label('create.members.person').replace('{position}', '1') });
    await waitFor(() => expect(person).toHaveAttribute('aria-invalid', 'true'));
    const ids = (person.getAttribute('aria-describedby') ?? '').split(' ');
    expect(ids).toContain('project-create-member-error');
    expect(document.getElementById('project-create-member-error')?.textContent).toContain(label('create.error.member'));
    await waitFor(() => expect(document.activeElement).toBe(person));
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('points each invalid Stage input at its error', async () => {
    renderCreate({ present: [] });
    fireEvent.change(await screen.findByLabelText(TITLE), { target: { value: 'Showroom fit-out' } });
    fireEvent.change(screen.getByLabelText(label('stage.duration').replace('{position}', '1')), { target: { value: 'x' } });
    submit();
    const name = screen.getByLabelText(label('stage.name').replace('{position}', '1'));
    const days = screen.getByLabelText(label('stage.duration').replace('{position}', '1'));
    await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'));
    expect((name.getAttribute('aria-describedby') ?? '').split(' ')).toContain('project-create-stage-name-error');
    expect(days).toHaveAttribute('aria-invalid', 'true');
    expect((days.getAttribute('aria-describedby') ?? '').split(' ')).toContain('project-create-stage-duration-error');
    // The page's own error paragraphs carry the icon `FormField` errors do.
    expect(document.getElementById('project-create-stage-name-error')?.querySelector('svg')).not.toBeNull();
  });

  it('aligns the start date to the end of its row, level with the amount and the currency', async () => {
    renderCreate({ present: [], forms: OVERRIDDEN });
    await screen.findByLabelText(required('Job name'));
    const start = document.getElementById('project-create-start')!.closest('[data-grid-cell]')!;
    expect(start.className).toContain('self-end');
  });

  it('gives a declared error on visibility a radio to focus', async () => {
    const forms: EffectiveFormsResponse = {
      forms: [{ ...OVERRIDDEN.forms[0]!, fields: OVERRIDDEN.forms[0]!.fields.map((f) => (f.key === 'visibility' ? { ...f, validation: { options: ['everyone'] } } : f)) }],
    };
    renderCreate({ present: [], forms });
    await screen.findByLabelText(required('Job name'));
    fillCore(required('Job name'));
    submit();
    await waitFor(() => expect(document.activeElement?.getAttribute('type')).toBe('radio'));
    expect(document.activeElement).toHaveAttribute('aria-invalid', 'true');
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('draws no visibility card when nothing is left in its section', async () => {
    const forms: EffectiveFormsResponse = {
      forms: [{ ...OVERRIDDEN.forms[0]!, fields: OVERRIDDEN.forms[0]!.fields.map((f) => (f.key === 'visibility' ? { ...f, section: 'details' } : f)) }],
    };
    renderCreate({ present: [], forms });
    await screen.findByLabelText(required('Job name'));
    expect(document.querySelector('[data-declared-section="visibility"]')).toBeNull();
    // The choice is still on the form, in the details section.
    expect(document.querySelector('[data-declared-section="details"] [role="radiogroup"]')).not.toBeNull();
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
