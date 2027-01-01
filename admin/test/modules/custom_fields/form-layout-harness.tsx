import { StrictMode, type ComponentType, type ReactNode } from 'react';
import { screen } from '@testing-library/react';
import { createMemoryRouter, Route, RouterProvider, Routes, useLocation } from 'react-router-dom';
import {
  type AdminFieldContribution,
  type EffectiveText,
  type FieldSlotProps,
  type FormLayoutDetail,
  type FormLayoutOverrideRowDto,
} from '@endora-commerce/contracts';
import { AuthProvider, ModulePresenceProvider } from '@endora-commerce/admin-kit/lib';
import { AdminContributionsProvider } from '@endora-commerce/admin-kit/zones';
import type { AdminContributions } from '@endora-commerce/admin-kit/contributions';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { Input } from '@endora-commerce/admin-kit/ui';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence } from '../../helpers/render-with-session';
import en from '../../../../packages/modules/custom_fields/i18n/en.json';
import coreEn from '../../../../packages/modules/_i18n/i18n/en.json';

/**
 * `specs/193-admin-form-extensions/` WP-L2 — the operator form layout screen's
 * harness: `/custom-fields/forms` and `/custom-fields/forms/:formId` in a data
 * router (the editor's unsaved-changes guard needs one), under the session,
 * module presence and the admin contributions the slot rows are judged by.
 * The pages are passed in, so each suite imports them after its own
 * `vi.mock` of the client.
 */

export const EN = en as Record<string, string>;
export const CORE_EN = coreEn as Record<string, string>;

/** The English sentence of a `custom_fields` key, with its `{params}` filled. */
export function tr(key: string, params: Record<string, string | number> = {}): string {
  const text = EN[key];
  if (text === undefined) throw new Error(`no English text for ${key}`);
  return text.replace(/\{(\w+)\}/gu, (_, name: string) => String(params[name] ?? `{${name}}`));
}

export const BUNDLE: Bundle = {
  custom_fields: EN,
  core: CORE_EN,
  organizations: {
    'forms.section.identity': 'Identity',
    'create.field.name': 'Name',
    'create.field.taxId': 'Tax ID',
    'create.field.parent': 'Parent organization (optional)',
  },
  acme_overlay: { 'labels.nip': 'NIP' },
  acme_erp: { 'slot.code': 'ERP code', 'slot.secret': 'Secret code' },
  acme_off: { 'slot.flag': 'Flag' },
};

export function row(fieldKey: string, patch: Partial<FormLayoutOverrideRowDto> = {}): FormLayoutOverrideRowDto {
  return {
    id: `row-${fieldKey}`,
    formId: 'organization.edit',
    fieldKey,
    labels: null,
    helps: null,
    placeholders: null,
    section: null,
    before: null,
    after: null,
    hidden: false,
    readOnly: false,
    version: 7,
    updatedAt: '2026-11-30T10:00:00.000Z',
    ...patch,
  };
}

type Field = FormLayoutDetail['fields'][number];
const ALL = ['label', 'help', 'placeholder', 'position', 'hidden', 'readOnly'] as const;

function hostLabel(key: string): EffectiveText {
  return { source: 'code', module: 'organizations', key };
}

function field(key: string, section: string, patch: Partial<Field> = {}): Field {
  return { key, core: { section, required: false }, code: [], operator: null, accepts: [...ALL], locks: [], status: 'active', notices: [], ...patch };
}

/** `GET /api/v1/admin/custom-fields/forms/organization.edit` for the fixture deployment. */
export function detail(patch: Partial<FormLayoutDetail> = {}): FormLayoutDetail {
  return {
    id: 'organization.edit',
    fieldSet: 'organization',
    mode: 'edit',
    ownerPresent: true,
    sections: [
      { key: 'identity', keys: ['name', 'taxId', 'phone'], label: hostLabel('forms.section.identity') },
      { key: 'extra', keys: ['parentId'] },
    ],
    fields: [
      field('name', 'identity', {
        core: { section: 'identity', required: true, label: hostLabel('create.field.name') },
        accepts: ['label', 'help', 'position', 'readOnly'],
        locks: [
          { kind: 'placeholder', reason: 'not-accepted' },
          { kind: 'hidden', reason: 'required' },
        ],
      }),
      field('taxId', 'identity', {
        core: { section: 'identity', required: false, label: hostLabel('create.field.taxId') },
        code: [{ module: 'acme_overlay', origin: 'deployment', kinds: ['label'], values: { label: { source: 'code', module: 'acme_overlay', key: 'labels.nip' } } }],
        operator: row('taxId', { labels: { en: 'VAT number', pl: 'Numer VAT' } }),
      }),
      field('phone', 'identity', {
        code: [{ module: 'acme_overlay', origin: 'deployment', kinds: ['readOnly'], values: { readOnly: true } }],
        locks: [{ kind: 'readOnly', reason: 'code-read-only' }],
      }),
      field('parentId', 'extra', {
        core: { section: 'extra', required: false, label: hostLabel('create.field.parent') },
        operator: row('parentId', { labels: { en: 'Parent', pl: 'Nadrzędna' } }),
      }),
      field('legacyCode', 'identity', { core: null, accepts: [], status: 'orphaned', operator: row('legacyCode', { hidden: true }) }),
    ],
    slots: [],
    ...patch,
  };
}

function SlotInput(props: FieldSlotProps<string>): ReactNode {
  return <Input {...props.control} value={props.value ?? ''} readOnly={props.readOnly} onChange={(event): void => props.onChange(event.target.value)} />;
}

export const slot = (key: string, labelKey: string, extra: Partial<AdminFieldContribution> = {}): AdminFieldContribution => ({
  fieldSet: 'organization',
  key,
  type: 'string',
  weight: 0,
  anchor: { field: 'taxId', position: 'after' },
  labelKey,
  component: () => Promise.resolve({ default: SlotInput }),
  ...extra,
});

/** `acme_erp` adds `code` and a permission-gated `secret`; `acme_off`, switched off, adds `flag`. */
export const CONTRIBUTIONS = [
  { moduleId: 'acme_erp', contributions: { fields: [slot('code', 'slot.code'), slot('secret', 'slot.secret', { requiredPermission: 'secrets:read' })] } },
  { moduleId: 'acme_off', contributions: { fields: [slot('flag', 'slot.flag')] } },
];

export interface FormLayoutScreens {
  FormLayoutPage: ComponentType;
  FormLayoutEditorPage: ComponentType;
}

function Where(): ReactNode {
  const location = useLocation();
  return (
    <p hidden data-testid="where">
      {location.pathname}
    </p>
  );
}

export function renderFormLayoutRoutes(
  screens: FormLayoutScreens,
  options: {
    initialEntries?: string[];
    permissions?: string[];
    language?: 'en' | 'pl';
    bundle?: Bundle;
    /** The admin contributions the slot rows are judged by; default {@link CONTRIBUTIONS}. */
    contributions?: readonly { moduleId: string; contributions: AdminContributions }[];
  } = {},
): ReturnType<typeof createMemoryRouter> {
  const { FormLayoutPage, FormLayoutEditorPage } = screens;
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <>
            <Where />
            <Routes>
              <Route path="/custom-fields/forms" element={<FormLayoutPage />} />
              <Route path="/custom-fields/forms/:formId" element={<FormLayoutEditorPage />} />
              <Route path="*" element={<p>elsewhere</p>} />
            </Routes>
          </>
        ),
      },
    ],
    { initialEntries: options.initialEntries ?? ['/custom-fields/forms/organization.edit'] },
  );
  renderWithI18n(
    <StrictMode>
      <AuthProvider initial={adminSession({ permissions: options.permissions ?? ['custom_fields:read', 'custom_fields:forms'] })}>
        <ModulePresenceProvider initial={modulePresence({ present: ['custom_fields', 'organizations', 'acme_erp', 'acme_overlay'], absent: ['acme_off'] })}>
          <AdminContributionsProvider entries={options.contributions ?? CONTRIBUTIONS}>
            <RouterProvider router={router} />
          </AdminContributionsProvider>
        </ModulePresenceProvider>
      </AuthProvider>
    </StrictMode>,
    options.bundle ?? BUNDLE,
    { language: options.language ?? 'en' },
  );
  return router;
}

export function currentPath(): string {
  return screen.getByTestId('where').textContent ?? '';
}
