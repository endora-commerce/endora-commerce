import { render, screen, within } from '@testing-library/react';
import { type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import {
  defineAdminForm,
  defineFieldSet,
  type AdminFieldContribution,
  type EffectiveField,
  type EffectiveFormsResponse,
  type EffectiveSlotOverride,
  type FieldSlotProps,
} from '@endora-commerce/contracts';
import { AuthProvider, EffectiveFormsProvider, ModulePresenceProvider, declaredFormLayout } from '@endora-commerce/admin-kit/lib';
import { DeclaredFormProvider, DeclaredFormSection, useDeclaredForm } from '@endora-commerce/admin-kit/components';
import { AdminContributionsProvider } from '@endora-commerce/admin-kit/zones';
import { TranslationProvider, type Bundle } from '@endora-commerce/admin-kit/i18n';
import { Input } from '@endora-commerce/admin-kit/ui';
import { adminSession, modulePresence } from '../helpers/render-with-session';

/**
 * `specs/193-admin-form-extensions/` T095 (WP-L2, D-300.17) — the kit applies
 * the operator rows on slot keys that the effective forms serve as
 * `forms[].slots`:
 *
 * - the label and the help in the **reader's** language, and never another
 *   language's text — without the reader's, the contribution's own (FR-092);
 * - `hidden`: the slot renders nothing, and its own module's slots anchored on
 *   it still render (its anchor stays, `formLayout`'s line);
 * - a position becomes the slot's anchor: `before`/`after` k →
 *   `{ field: k, position }`, a section alone → `{ section, position: 'end' }`;
 * - an entry for a slot the form does not render is ignored.
 */

const FIELD_SET = defineFieldSet({
  id: 'organization',
  ownerModuleId: 'organizations',
  fields: [
    { key: 'name', type: 'string', required: true, accepts: ['label'] },
    { key: 'taxId', type: 'string', required: false, accepts: ['label'] },
    { key: 'phone', type: 'string', required: false, accepts: ['label'] },
  ],
});
const SECTIONS = [
  { key: 'identity', keys: ['name', 'taxId'] },
  { key: 'contact', keys: ['phone'] },
] as const;
const FORM = defineAdminForm({ id: 'organization.edit', fieldSet: 'organization', mode: 'edit', sections: SECTIONS });

function SlotInput(props: FieldSlotProps<string>): ReactNode {
  return <Input {...props.control} value={props.value ?? ''} readOnly={props.readOnly} onChange={(event): void => props.onChange(event.target.value)} />;
}

const slot = (key: string, anchor: AdminFieldContribution['anchor'], labelKey: string, helpKey?: string): AdminFieldContribution => ({
  fieldSet: 'organization',
  key,
  type: 'string',
  weight: 0,
  anchor,
  labelKey,
  ...(helpKey === undefined ? {} : { helpKey }),
  component: () => Promise.resolve({ default: SlotInput }),
});

const CONTRIBUTIONS = [
  {
    moduleId: 'acme_erp',
    contributions: {
      fields: [
        slot('code', { field: 'taxId', position: 'after' }, 'slot.code', 'slot.codeHelp'),
        // Anchored on the module's own slot: it stays when that slot is hidden.
        slot('branch', { field: 'acme_erp.code', position: 'after' }, 'slot.branch'),
      ],
    },
  },
];

function effective(slots: EffectiveSlotOverride[] | undefined): EffectiveFormsResponse {
  let order = 0;
  const fields = SECTIONS.flatMap((section) =>
    section.keys.map((key): EffectiveField => ({
      key,
      section: section.key,
      order: order++,
      readOnly: false,
      hidden: false,
      control: null,
      overriddenBy: [],
      operatorKinds: [],
    })),
  );
  return { forms: [{ id: FORM.id, fieldSet: 'organization', fields, ...(slots === undefined ? {} : { slots }) }] };
}

const BUNDLES: Record<'en' | 'pl', Bundle> = {
  en: { acme_erp: { 'slot.code': 'ERP code', 'slot.codeHelp': 'From the ERP.', 'slot.branch': 'Branch' } },
  pl: { acme_erp: { 'slot.code': 'Kod ERP', 'slot.codeHelp': 'Z ERP.', 'slot.branch': 'Oddział' } },
};

function Host(): ReactNode {
  const declared = useDeclaredForm({
    form: FORM,
    fieldSet: FIELD_SET,
    recordId: 'org-1',
    values: {},
    initialValues: {},
    onChange: () => undefined,
    render: {
      name: { label: 'Name', input: (p) => <Input {...p.control} readOnly value="" /> },
      taxId: { label: 'Tax ID', input: (p) => <Input {...p.control} readOnly value="" /> },
      phone: { label: 'Phone', input: (p) => <Input {...p.control} readOnly value="" /> },
    },
  });
  return (
    <DeclaredFormProvider form={FORM} declared={declared}>
      <section aria-label="identity">
        <DeclaredFormSection section="identity" />
      </section>
      <section aria-label="contact">
        <DeclaredFormSection section="contact" />
      </section>
    </DeclaredFormProvider>
  );
}

function mount(slots: EffectiveSlotOverride[] | undefined, language: 'en' | 'pl' = 'en') {
  return render(
    <TranslationProvider language={language} initialBundle={BUNDLES[language]} initialFallbackBundle={BUNDLES.en}>
      <AuthProvider initial={adminSession({ permissions: ['*'] })}>
        <ModulePresenceProvider initial={modulePresence({ present: ['organizations', 'acme_erp'] })}>
          <AdminContributionsProvider entries={CONTRIBUTIONS}>
            <EffectiveFormsProvider initial={effective(slots)}>
              <Host />
            </EffectiveFormsProvider>
          </AdminContributionsProvider>
        </ModulePresenceProvider>
      </AuthProvider>
    </TranslationProvider>,
  );
}

/** The labels of a section's rendered fields, in order. */
function labelsIn(section: string): string[] {
  return within(screen.getByRole('region', { name: section }))
    .getAllByText((_, element) => element?.tagName === 'LABEL')
    .map((label) => (label.textContent ?? '').replace(/\s*\*$/u, '').trim());
}

const operator = (en: string, pl: string) => ({ source: 'operator' as const, text: { en, pl } });

describe('the kit applies forms[].slots (T095, D-300.17)', () => {
  it('renders the contribution as declared when no operator row is served', async () => {
    mount(undefined);
    await screen.findByRole('textbox', { name: 'ERP code' });
    expect(labelsIn('identity')).toEqual(['Name', 'Tax ID', 'ERP code', 'Branch']);
  });

  it('replaces the label and the help with the operator text in the reader’s language', async () => {
    const slots = [{ key: 'acme_erp.code', label: operator('Ledger code', 'Kod księgowy'), help: operator('Ask finance.', 'Zapytaj księgowość.'), hidden: false, operatorKinds: ['label', 'help'] }];
    const first = mount(slots);
    expect(await screen.findByRole('textbox', { name: 'Ledger code' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'ERP code' })).toBeNull();
    first.unmount();

    mount(slots, 'pl');
    expect(await screen.findByRole('textbox', { name: 'Kod księgowy' })).toBeInTheDocument();
  });

  it('shows the operator’s English text where the reader’s language has none, never a third language’s (issue #2599)', async () => {
    mount(
      [{ key: 'acme_erp.code', label: { source: 'operator', text: { de: 'Hauptbuchcode', en: 'Ledger code' } }, hidden: false, operatorKinds: ['label'] }],
      'pl',
    );
    expect(await screen.findByRole('textbox', { name: 'Ledger code' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Kod ERP' })).toBeNull();
  });

  it('renders nothing for a hidden slot and keeps the slots of its module anchored on it', async () => {
    mount([{ key: 'acme_erp.code', hidden: true, operatorKinds: ['hidden'] }]);
    await screen.findByRole('textbox', { name: 'Branch' });
    expect(screen.queryByRole('textbox', { name: 'ERP code' })).toBeNull();
    expect(labelsIn('identity')).toEqual(['Name', 'Tax ID', 'Branch']);
  });

  it('moves a slot before or after the core key its position names', async () => {
    mount([{ key: 'acme_erp.code', position: { before: 'name' }, hidden: false, operatorKinds: ['position'] }]);
    await screen.findByRole('textbox', { name: 'ERP code' });
    expect(labelsIn('identity')).toEqual(['ERP code', 'Branch', 'Name', 'Tax ID']);
  });

  it('moves a slot to the end of the section its position names', async () => {
    mount([{ key: 'acme_erp.code', position: { section: 'contact' }, hidden: false, operatorKinds: ['position'] }]);
    await screen.findByRole('textbox', { name: 'ERP code' });
    expect(labelsIn('identity')).toEqual(['Name', 'Tax ID']);
    expect(labelsIn('contact')).toEqual(['Phone', 'ERP code', 'Branch']);
  });

  it('ignores an entry for a slot the form does not render', async () => {
    mount([{ key: 'acme_gone.note', label: operator('Gone', 'Brak'), hidden: true, operatorKinds: ['label', 'hidden'] }]);
    await screen.findByRole('textbox', { name: 'ERP code' });
    expect(labelsIn('identity')).toEqual(['Name', 'Tax ID', 'ERP code', 'Branch']);
  });
});

describe('declaredFormLayout reads the served slot rows (T095)', () => {
  const form = { sections: SECTIONS.map((section) => ({ key: section.key, keys: [...section.keys] })) };
  const slots = [
    { moduleId: 'acme_erp', key: 'code', anchor: { field: 'taxId', position: 'after' as const }, weight: 0 },
    { moduleId: 'acme_erp', key: 'branch', anchor: { field: 'acme_erp.code', position: 'after' as const }, weight: 0 },
  ];
  const keysOf = (sections: ReturnType<typeof declaredFormLayout>) => sections.map((section) => [section.key, section.items.map((item) => item.key)]);

  it('hides a slot by its wire key and moves another to its operator anchor', () => {
    const forms = effective([
      { key: 'acme_erp.code', hidden: true, position: { after: 'phone' }, operatorKinds: ['hidden', 'position'] },
    ]).forms[0];
    expect(keysOf(declaredFormLayout({ form, effective: forms, slots, values: {} }))).toEqual([
      ['identity', ['name', 'taxId']],
      ['contact', ['phone', 'acme_erp.branch']],
    ]);
  });
});
