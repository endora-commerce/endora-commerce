import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  PRODUCT_FORMS,
  type AdminFieldContribution,
  type EffectiveField,
  type EffectiveFormsResponse,
  type FieldSlotProps,
  type ProductEditorFieldZoneProps,
  type ScopeRef,
} from '@endora-commerce/contracts';
import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { EffectiveFormsProvider } from '@endora-commerce/admin-kit/lib';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import { CH_RETAIL, PRODUCT_ID, VALID_SCOPES, en, renderEditor, scopedValuesResponse, setUpEditorApi } from './product-editor-harness';

/**
 * `specs/193-admin-form-extensions/` WP-P4, T062 / T063 (FR-121, FR-122;
 * `contracts/product-editor-adoption.md` §2 P-2, §3) — the product editor's
 * *Identity* section renders the declared form `product.edit`'s section
 * `identity` (`type`, `attributeSetId`), so what a deployment declares reaches
 * it with no edit under `packages/modules/catalog/`, at Global, Channel and
 * Channel × language alike (an override is presentation, and applies at every
 * scope; both fields are global-only, so below Global they show the Global
 * value read-only, as before):
 *
 * - a label override relabels the field;
 * - a help override gives the field a help tip at Global (the kit's
 *   global-only view below Global carries no help tip, the editor's own
 *   included);
 * - a position override moves it within the section;
 * - a hidden override removes the attribute set (the type is required on
 *   create, so it accepts no `hidden`); the SKU, no key of the field set,
 *   stays, and with it the section;
 * - a read-only override locks the attribute set on top of the editor's own
 *   scope rules: no select at Global, and no "Edit at Global" below it;
 * - a module's slot field sits at its anchor inside the section.
 *
 * And the zones the four PIM modules contribute to are where they were, under
 * the same names and with the same props, overrides applied to the section or
 * not: the section mounts no zone of its own (it never had one),
 * `product.editor.details.before` renders once, before it, and
 * `product.editor.field.after` renders after the name, the description and (at
 * Global) the categories, as the T052 snapshot records them.
 *
 * That the section is otherwise unchanged with no override and no slot is
 * `ProductEditor.adoption-snapshot.test.tsx` (T052), held unedited.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { api: double } = await import('./product-editor-api-double');
  return { ...actual, apiClient: double };
});

const { ProductEditor } = await import('../../../../packages/modules/catalog/src/admin/pages/ProductEditor');

const SLOT_MODULE = 'acme_pim';
const ZONE_MODULE = 'pim_probe';
/** The attribute set the scoped-values fixture's product is in. */
const SET_ID = '00000000-0000-4000-8000-0000000000e1';

/** What each `product.editor.field.after` mount was handed, by `fieldPath`. */
const handed = new Map<string, ProductEditorFieldZoneProps>();
/** What `product.editor.details.before` was handed. */
const before: Array<Record<string, unknown>> = [];

function FieldZoneProbe(props: ProductEditorFieldZoneProps): ReactNode {
  handed.set(props.fieldPath, props);
  return <span data-testid={`zone-${props.fieldPath}`} data-zone="product.editor.field.after" />;
}

function DetailsBeforeProbe(props: Record<string, unknown>): ReactNode {
  before.push(props);
  return <span data-testid="zone-details-before" data-zone="product.editor.details.before" />;
}

function SlotInput(props: FieldSlotProps<string>): ReactNode {
  return <input {...props.control} data-testid="slot-erp-family" value={props.value ?? ''} readOnly={props.readOnly} onChange={(event): void => props.onChange(event.target.value)} />;
}

const SLOT: AdminFieldContribution = {
  fieldSet: 'product',
  forms: [PRODUCT_FORMS.edit.id],
  key: 'erpFamily',
  type: 'string',
  anchor: { field: 'type', position: 'after' },
  weight: 0,
  labelKey: 'slot.erpFamily',
  component: () => Promise.resolve({ default: SlotInput }),
};

const CONTRIBUTIONS: AdminContributions = {
  zones: [
    zoneComponent('product.editor.field.after', () => Promise.resolve({ default: FieldZoneProbe as never })),
    zoneComponent('product.editor.details.before', () => Promise.resolve({ default: DetailsBeforeProbe as never })),
  ],
};
const REGISTRY = (withSlot: boolean) => [
  { moduleId: ZONE_MODULE, contributions: CONTRIBUTIONS },
  ...(withSlot ? [{ moduleId: SLOT_MODULE, contributions: { fields: [SLOT] } as AdminContributions }] : []),
];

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

/** `product.edit` in its declared place, with `extra` applied to the named fields. */
function editForm(extra: Record<string, Partial<EffectiveField>> = {}): EffectiveFormsResponse {
  let order = 0;
  const fields = PRODUCT_FORMS.edit.sections.flatMap((section) => section.keys.map((key) => field(key, section.key, order++, extra[key] ?? {})));
  return { forms: [{ id: PRODUCT_FORMS.edit.id, fieldSet: 'product', fields }] };
}

function read(scope: ScopeRef) {
  return scopedValuesResponse({ scope, version: '3', validScopes: VALID_SCOPES });
}

/** The attribute-set list the editor reads beside the product: the product's own set. */
function attributeSets(path: string): unknown {
  if (path === '/api/v1/admin/catalog/attribute-sets') return { data: [{ id: SET_ID, code: 'tools', isSystem: false }] };
  return undefined;
}

const SCOPES: ReadonlyArray<[string, string, ScopeRef]> = [
  ['Global', 'scope=global', { level: 'global' }],
  ['Channel', `scope=channel&channel=${CH_RETAIL}`, { level: 'channel', channelId: CH_RETAIL }],
  ['Channel × language', `scope=cl&channel=${CH_RETAIL}&language=pl-PL`, { level: 'channel_language', channelId: CH_RETAIL, languageCode: 'pl-PL' }],
];

const OPERATOR = (text: string) => ({ source: 'operator' as const, text: { en: text } });
const SKU = en['productEditor.field.sku']!;
const TYPE = en['productEditor.field.type']!;
const ATTRIBUTE_SET = en['productEditor.field.attributeSet']!;
const IDENTITY = en['productEditor.section.identity']!;
/** The kit's way from a global-only field to Global, as the `core` bundle words it. */
const CORE = shippedCoreBundle('en').core as Record<string, string>;
const EDIT_AT_GLOBAL = CORE['scopedField.editAt']!.replace('{scope}', CORE['scopedField.scope.global']!);

async function open(query: string, forms: EffectiveFormsResponse, withSlot = false): Promise<void> {
  handed.clear();
  before.length = 0;
  setUpEditorApi({ read, extra: attributeSets });
  function Editor(): ReactNode {
    return (
      <EffectiveFormsProvider initial={forms}>
        <ProductEditor />
      </EffectiveFormsProvider>
    );
  }
  renderEditor(Editor, {
    url: `/catalog/products/${PRODUCT_ID}?${query}&tab=details`,
    contributions: REGISTRY(withSlot),
    present: [ZONE_MODULE, ...(withSlot ? [SLOT_MODULE] : [])],
  });
  await screen.findByRole('region', { name: en['productEditor.section.content']! });
}

const identity = (): Promise<HTMLElement> => screen.findByRole('region', { name: IDENTITY });

/** A label's element within the section, by its exact text. */
const labelOf = (section: HTMLElement, text: string): HTMLElement => within(section).getByText(text, { selector: 'label' });

afterEach(() => cleanup());

describe('the Identity section renders the declared form product.edit, at every scope (193 T062)', () => {
  for (const [label, query, scope] of SCOPES) {
    describe(`at ${label}`, () => {
      it('a label override relabels the field, and leaves the others alone', async () => {
        await open(query, editForm({ type: { label: OPERATOR('Product kind') }, attributeSetId: { label: OPERATOR('Family') } }));
        const section = await identity();
        expect(await within(section).findByText('Product kind')).toBeInTheDocument();
        expect(within(section).queryByText(TYPE, { selector: 'label' })).toBeNull();
        expect(within(section).getByRole('textbox', { name: 'Product kind' })).toHaveAttribute('readonly');
        expect(within(section).queryByText(ATTRIBUTE_SET, { selector: 'label' })).toBeNull();
        // At Global the set is the editor's own select, named by the override; below, the Global value read-only.
        if (scope.level === 'global') expect(within(section).getByRole('combobox', { name: 'Family' })).toBeInTheDocument();
        else expect(within(section).getByRole('textbox', { name: 'Family' })).toHaveAttribute('readonly');
        // The SKU is no key of the field set: it keeps its own label.
        expect(labelOf(section, SKU)).toBeInTheDocument();
      });

      it('a help override gives the field a help tip at Global, naming the field; below it, the global-only view shows none, as before', async () => {
        await open(query, editForm({ attributeSetId: { help: OPERATOR('Pick the family the ERP assigns.') } }));
        const section = await identity();
        if (scope.level === 'global') {
          const tip = await within(section).findByRole('button', { name: `More information ${ATTRIBUTE_SET}` });
          tip.click();
          expect(await within(section).findByText('Pick the family the ERP assigns.')).toBeInTheDocument();
        } else {
          // A global-only field outside Global is the kit's locked view, which carries no help tip of any origin.
          await within(section).findByRole('textbox', { name: ATTRIBUTE_SET });
          expect(within(section).queryByRole('button', { name: `More information ${ATTRIBUTE_SET}` })).toBeNull();
        }
      });

      it('a position override moves the field within the section, after the SKU', async () => {
        await open(query, editForm({ type: { order: 100 } }));
        const section = await identity();
        const sku = labelOf(section, SKU);
        const type = labelOf(section, TYPE);
        const set = labelOf(section, ATTRIBUTE_SET);
        expect(sku.compareDocumentPosition(set) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(set.compareDocumentPosition(type) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      });

      it('a hidden override removes the attribute set, and nothing else: the section stays with the SKU and the type', async () => {
        await open(query, editForm({ attributeSetId: { hidden: true } }));
        const section = await identity();
        await within(section).findByText(TYPE, { selector: 'label' });
        expect(within(section).queryByText(ATTRIBUTE_SET, { selector: 'label' })).toBeNull();
        expect(within(section).queryByRole('combobox', { name: ATTRIBUTE_SET })).toBeNull();
        expect(within(section).queryByRole('textbox', { name: ATTRIBUTE_SET })).toBeNull();
        expect(labelOf(section, SKU)).toBeInTheDocument();
      });

      it('a read-only override locks the attribute set on top of the scope rules', async () => {
        await open(query, editForm({ attributeSetId: { readOnly: true } }));
        const section = await identity();
        await waitFor(() => expect(within(section).getByRole('textbox', { name: ATTRIBUTE_SET })).toHaveAttribute('readonly'));
        expect(within(section).queryByRole('combobox', { name: ATTRIBUTE_SET })).toBeNull();
        // The set's name, read from the list, as the read-only select shows it.
        expect(within(section).getByRole('textbox', { name: ATTRIBUTE_SET })).toHaveValue('tools');
        // The SKU is not locked by it: at Global it stays editable…
        if (scope.level === 'global') expect(within(section).getByRole('textbox', { name: SKU })).not.toHaveAttribute('readonly');
        else {
          // …and below Global it keeps its way to Global, which the locked attribute set no longer offers.
          const at = (fieldPath: string): HTMLElement => section.querySelector<HTMLElement>(`[data-field="${fieldPath}"]`)!;
          expect(within(at('product:sku')).getByRole('button', { name: EDIT_AT_GLOBAL })).toBeInTheDocument();
          expect(within(at('product:attributeSetId')).queryByRole('button', { name: EDIT_AT_GLOBAL })).toBeNull();
        }
      });

      it('a module’s slot field sits at its anchor, after Type and before Attribute Set, inside the section', async () => {
        await open(query, editForm(), true);
        const section = await identity();
        const slot = await within(section).findByTestId('slot-erp-family');
        const type = labelOf(section, TYPE);
        const set = labelOf(section, ATTRIBUTE_SET);
        expect(type.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(slot.compareDocumentPosition(set) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        // Slot values are the product's, written at Global: below it the section says so.
        if (scope.level === 'global') expect(within(section).queryByTestId('product-slot-global-note')).toBeNull();
        else expect(within(section).getByTestId('product-slot-global-note')).toBeInTheDocument();
      });
    });
  }
});

describe('the paid-module zones after the swap: the same names, the same places, the same props (193 T063, FR-122, P-2)', () => {
  for (const [label, query, scope] of SCOPES) {
    for (const [overrides, what] of [
      [{}, 'with no override'],
      [{ type: { label: OPERATOR('Product kind') }, attributeSetId: { readOnly: true, help: OPERATOR('Set by the ERP.') } }, 'with label, read-only and help overrides on the section'],
      [{ attributeSetId: { hidden: true } }, 'with the attribute set hidden'],
    ] as const) {
      it(`at ${label}, ${what}`, async () => {
        await open(query, editForm(overrides as Record<string, Partial<EffectiveField>>));
        const section = await identity();
        const mounts: ReadonlyArray<readonly [string, string]> = [
          ['name', 'pf-name'],
          ['description', 'pf-description'],
          ...(scope.level === 'global' ? [['categories', 'pf-product-categoryIds'] as const] : []),
        ];
        for (const [fieldPath] of mounts) {
          await waitFor(() => expect(screen.getByTestId(`zone-${fieldPath}`), fieldPath).toBeInTheDocument());
        }
        await waitFor(() => expect(screen.getByTestId('zone-details-before')).toBeInTheDocument());

        // The section mounts no zone, as before the swap.
        expect(section.querySelector('[data-zone]')).toBeNull();
        // `product.editor.field.after` renders exactly as often as before on the tab, inside each field's notes, after its control.
        expect(document.querySelectorAll('[data-zone="product.editor.field.after"]')).toHaveLength(mounts.length);
        for (const [fieldPath, control] of mounts) {
          const probe = screen.getByTestId(`zone-${fieldPath}`);
          expect(probe.closest(`[id="${control}-note"]`), fieldPath).not.toBeNull();
          expect(document.getElementById(control)!.compareDocumentPosition(probe) & Node.DOCUMENT_POSITION_FOLLOWING, fieldPath).toBeTruthy();
          const props = handed.get(fieldPath)!;
          expect(Object.keys(props).sort(), fieldPath).toEqual(['fieldPath', 'languageCodes', 'productId', 'saveSession', 'scope']);
          expect(props).toMatchObject({ productId: PRODUCT_ID, fieldPath, scope, languageCodes: null });
        }
        // The section comes before every Content zone.
        expect(section.compareDocumentPosition(screen.getByTestId('zone-name')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        const sessions = new Set([...handed.values()].map((props) => props.saveSession.sessionId));
        expect(sessions.size).toBe(1);

        // `product.editor.details.before`: once, before the section, with its two props.
        expect(document.querySelectorAll('[data-zone="product.editor.details.before"]')).toHaveLength(1);
        expect(screen.getByTestId('zone-details-before').compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        const last = before[before.length - 1]!;
        expect(Object.keys(last).sort()).toEqual(['productId', 'saveSession']);
        expect(last['productId']).toBe(PRODUCT_ID);
        expect((last['saveSession'] as { sessionId: string }).sessionId).toBe([...sessions][0]);
      });
    }
  }
});
