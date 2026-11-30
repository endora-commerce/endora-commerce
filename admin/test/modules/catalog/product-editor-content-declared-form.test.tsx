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
  type ScopedFieldView,
} from '@endora-commerce/contracts';
import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { EffectiveFormsProvider } from '@endora-commerce/admin-kit/lib';
import { CH_RETAIL, PRODUCT_ID, VALID_SCOPES, en, renderEditor, scopedField, scopedValuesResponse, setUpEditorApi } from './product-editor-harness';

/**
 * `specs/193-admin-form-extensions/` WP-P2, T062 / T063 (FR-121, FR-122;
 * `contracts/product-editor-adoption.md` §2 P-2, §3) — the product editor's
 * *Content* section (`name`, `urlKey`, `description`) renders through the
 * declared form `product.edit`, so what a deployment declares reaches it with
 * no edit under `packages/modules/catalog/`, at Global, Channel and Channel ×
 * language alike (an override is presentation, and applies at every scope):
 *
 * - a label override relabels the field;
 * - a hidden override removes the field;
 * - a read-only override locks the field on top of the editor's own scope
 *   rules — no editable control and no "Use value from …" choice;
 * - a module's slot field sits at its anchor inside the section.
 *
 * And the zone the four PIM modules contribute to, `product.editor.field.after`,
 * still renders after each Content field it rendered after before — `name` and
 * `description` — under the same name, inside the field's notes, with exactly
 * the props it had: `productId`, `fieldPath`, `scope`, `languageCodes: null`
 * and the editor's `saveSession`, overrides applied or not.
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

/** What each `product.editor.field.after` mount was handed, by `fieldPath`. */
const handed = new Map<string, ProductEditorFieldZoneProps>();

function ZoneProbe(props: ProductEditorFieldZoneProps): ReactNode {
  handed.set(props.fieldPath, props);
  return <span data-testid={`zone-${props.fieldPath}`} />;
}

function SlotInput(props: FieldSlotProps<string>): ReactNode {
  return <input {...props.control} data-testid="slot-erp-name" value={props.value ?? ''} readOnly={props.readOnly} onChange={(event): void => props.onChange(event.target.value)} />;
}

const SLOT: AdminFieldContribution = {
  fieldSet: 'product',
  forms: [PRODUCT_FORMS.edit.id],
  key: 'erpName',
  type: 'string',
  anchor: { field: 'name', position: 'after' },
  weight: 0,
  labelKey: 'slot.erpName',
  component: () => Promise.resolve({ default: SlotInput }),
};

const CONTRIBUTIONS: AdminContributions = {
  zones: [zoneComponent('product.editor.field.after', () => Promise.resolve({ default: ZoneProbe as never }))],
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

/** A field's view at a scope: its own value at Global, the inherited one below. */
function at<T>(scope: ScopeRef, value: T | null, over: Partial<ScopedFieldView<T>> = {}): ScopedFieldView<T> {
  if (scope.level === 'global') return scopedField<T>(value, over);
  return scopedField<T>(value, { source: 'inherited_global', inheritedValue: { value, level: 'G' }, ...over });
}

function read(scope: ScopeRef) {
  return scopedValuesResponse({
    scope,
    version: '3',
    validScopes: VALID_SCOPES,
    fields: {
      name: at(scope, 'Drill', { required: true }),
      description: at<string>(scope, 'A cordless drill.'),
      status: at<'active' | 'inactive'>(scope, 'active'),
      window: at(scope, { from: null, until: null }, { levels: ['G', 'C'], supportedHere: scope.level !== 'channel_language' }),
      audience: at(scope, { visibility: 'public' as const, allowedOrganizationIds: [] }, { levels: ['G', 'C'], supportedHere: scope.level !== 'channel_language' }),
      urlKey: at(scope, 'drill', { required: true }),
    },
  });
}

const SCOPES: ReadonlyArray<[string, string, ScopeRef]> = [
  ['Global', 'scope=global', { level: 'global' }],
  ['Channel', `scope=channel&channel=${CH_RETAIL}`, { level: 'channel', channelId: CH_RETAIL }],
  ['Channel × language', `scope=cl&channel=${CH_RETAIL}&language=pl-PL`, { level: 'channel_language', channelId: CH_RETAIL, languageCode: 'pl-PL' }],
];

const OPERATOR = (text: string) => ({ source: 'operator' as const, text: { en: text } });

async function open(query: string, forms: EffectiveFormsResponse, withSlot = false): Promise<HTMLElement> {
  handed.clear();
  setUpEditorApi({ read });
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
  return screen.findByRole('region', { name: en['productEditor.section.content']! });
}

afterEach(() => cleanup());

describe('the Content section renders the declared form product.edit, at every scope (193 T062)', () => {
  for (const [label, query, scope] of SCOPES) {
    describe(`at ${label}`, () => {
      it('a label override relabels the field, and leaves the others alone', async () => {
        const content = await open(query, editForm({ name: { label: OPERATOR('Product title') } }));
        expect(await within(content).findByRole('textbox', { name: 'Product title' })).toBeInTheDocument();
        expect(within(content).queryByRole('textbox', { name: en['productEditor.field.name']! })).toBeNull();
        expect(within(content).getByRole('textbox', { name: en['productEditor.field.urlKey']! })).toBeInTheDocument();
        if (scope.level !== 'global') {
          // The scope choice names the field by its effective label too.
          expect(within(content).getByRole('checkbox', { name: new RegExp(`for Product title$`) })).toBeInTheDocument();
        }
      });

      it('a help override adds a help tip naming the field, and its text is the override’s', async () => {
        const content = await open(query, editForm({ urlKey: { help: OPERATOR('Letters and hyphens only; the storefront router rejects the rest.') } }));
        const tip = await within(content).findByRole('button', { name: `More information ${en['productEditor.field.urlKey']!}` });
        tip.click();
        expect(await within(content).findByText('Letters and hyphens only; the storefront router rejects the rest.')).toBeInTheDocument();
        // No other Content field gained one.
        expect(within(content).queryByRole('button', { name: `More information ${en['productEditor.field.name']!}` })).toBeNull();
      });

      it('a hidden override removes the field, and nothing else', async () => {
        const content = await open(query, editForm({ description: { hidden: true } }));
        await within(content).findByRole('textbox', { name: en['productEditor.field.name']! });
        expect(within(content).queryByRole('textbox', { name: en['productEditor.field.description']! })).toBeNull();
        expect(within(content).getByRole('textbox', { name: en['productEditor.field.urlKey']! })).toBeInTheDocument();
      });

      it('a read-only override locks the field on top of the scope rules: no editable control, no scope choice', async () => {
        const content = await open(query, editForm({ name: { readOnly: true } }));
        const name = await within(content).findByRole('textbox', { name: en['productEditor.field.name']! });
        expect(name).toHaveAttribute('readonly');
        expect(within(content).queryByRole('checkbox', { name: /for Name$/ })).toBeNull();
        // The URL key is not locked: at Global it is editable, below it still offers its choice.
        const urlKey = within(content).getByRole('textbox', { name: en['productEditor.field.urlKey']! });
        if (scope.level === 'global') expect(urlKey).not.toHaveAttribute('readonly');
        else expect(within(content).getByRole('checkbox', { name: /for URL key$/ })).toBeInTheDocument();
      });

      it('a module’s slot field sits at its anchor, after Name and before the URL key, inside the section', async () => {
        const content = await open(query, editForm(), true);
        const slot = await within(content).findByTestId('slot-erp-name');
        const name = within(content).getByRole('textbox', { name: en['productEditor.field.name']! });
        const urlKey = within(content).getByRole('textbox', { name: en['productEditor.field.urlKey']! });
        expect(name.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(slot.compareDocumentPosition(urlKey) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      });
    });
  }
});

describe('product.editor.field.after after the swap: the same zone, after each Content field, with the same props (193 T063, FR-122, P-2)', () => {
  for (const [label, query, scope] of SCOPES) {
    for (const [overrides, what] of [
      [{}, 'with no override'],
      [{ name: { label: OPERATOR('Product title') }, description: { readOnly: true } }, 'with a label and a read-only override'],
    ] as const) {
      it(`at ${label}, ${what}`, async () => {
        const content = await open(query, editForm(overrides as Record<string, Partial<EffectiveField>>));
        await waitFor(() => expect(within(content).getByTestId('zone-name')).toBeInTheDocument());
        await waitFor(() => expect(within(content).getByTestId('zone-description')).toBeInTheDocument());
        // After Name's control and after Description's, in each field's notes — as before.
        for (const [fieldPath, control] of [
          ['name', 'pf-name'],
          ['description', 'pf-description'],
        ] as const) {
          const probe = within(content).getByTestId(`zone-${fieldPath}`);
          expect(probe.closest(`[id="${control}-note"]`), fieldPath).not.toBeNull();
          expect(document.getElementById(control)!.compareDocumentPosition(probe) & Node.DOCUMENT_POSITION_FOLLOWING, fieldPath).toBeTruthy();
        }
        // The URL key never had a mount, and has none.
        expect(within(content).queryByTestId('zone-urlKey')).toBeNull();
        for (const fieldPath of ['name', 'description']) {
          const props = handed.get(fieldPath)!;
          expect(Object.keys(props).sort(), fieldPath).toEqual(['fieldPath', 'languageCodes', 'productId', 'saveSession', 'scope']);
          expect(props).toMatchObject({ productId: PRODUCT_ID, fieldPath, scope, languageCodes: null });
          expect(props.saveSession, fieldPath).toEqual(expect.objectContaining({ sessionId: expect.any(String) }));
        }
        // One editor, one save session, handed to both.
        expect(handed.get('name')!.saveSession.sessionId).toBe(handed.get('description')!.saveSession.sessionId);
      });
    }
  }
});
