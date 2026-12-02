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
 * `specs/193-admin-form-extensions/` WP-P5, T062 / T063 (FR-121, FR-122;
 * `contracts/product-editor-adoption.md` §2 P-2, §3) — the product editor's
 * *Categories* section renders the declared form `product.edit`'s section
 * `categories` (`categories`), so what a deployment declares reaches it with no
 * edit under `packages/modules/catalog/`, at Global, Channel and Channel ×
 * language alike (an override is presentation, and applies at every scope; the
 * field is global-only, so below Global it shows the Global categories, named,
 * read-only, as before):
 *
 * - a label override relabels the field — the tree picker's group at Global,
 *   the read-only names below it;
 * - a help override gives the field a help tip at Global (the kit's
 *   global-only view below Global carries no help tip, the editor's own
 *   included);
 * - a position override places a field of another adopted section in the
 *   section, before the categories;
 * - a hidden override removes the field, and with it the section, which holds
 *   nothing else; the sections around it stay;
 * - a read-only override locks the field on top of the editor's own scope
 *   rules: no tree picker at Global, and no "Edit at Global" below it;
 * - a module's slot field sits at its anchor inside the section.
 *
 * And the zones the four PIM modules contribute to are where they were, under
 * the same names and with the same props, overrides applied to the section or
 * not: `product.editor.field.after` renders after the name, the description
 * and, at Global, the categories — inside the Categories section, in the
 * field's notes, after its control — and `product.editor.details.before` once,
 * before every section. Hiding the categories takes the field's notes with
 * it, its mount included, as hiding the description does in Content.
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
const TOOLS = '00000000-0000-4000-8000-0000001935c1';
const DRILLS = '00000000-0000-4000-8000-0000001935c2';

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
  return <input {...props.control} data-testid="slot-erp-taxonomy" value={props.value ?? ''} readOnly={props.readOnly} onChange={(event): void => props.onChange(event.target.value)} />;
}

const SLOT: AdminFieldContribution = {
  fieldSet: 'product',
  forms: [PRODUCT_FORMS.edit.id],
  key: 'erpTaxonomy',
  type: 'string',
  anchor: { field: 'categories', position: 'after' },
  weight: 0,
  labelKey: 'slot.erpTaxonomy',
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

/** The product is in Drills, a child of Tools. */
function read(scope: ScopeRef) {
  const response = scopedValuesResponse({ scope, version: '3', validScopes: VALID_SCOPES });
  response.data.product.categoryIds = [DRILLS];
  return response;
}

/** The category tree the editor reads beside the product. */
function categories(path: string): unknown {
  if (path === '/api/v1/admin/catalog/categories') {
    return {
      data: [
        { id: TOOLS, parentCategoryId: null, name: { en: 'Tools' }, slug: 'tools', sortOrder: 0 },
        { id: DRILLS, parentCategoryId: TOOLS, name: { en: 'Drills' }, slug: 'drills', sortOrder: 0 },
      ],
    };
  }
  return undefined;
}

const SCOPES: ReadonlyArray<[string, string, ScopeRef]> = [
  ['Global', 'scope=global', { level: 'global' }],
  ['Channel', `scope=channel&channel=${CH_RETAIL}`, { level: 'channel', channelId: CH_RETAIL }],
  ['Channel × language', `scope=cl&channel=${CH_RETAIL}&language=pl-PL`, { level: 'channel_language', channelId: CH_RETAIL, languageCode: 'pl-PL' }],
];

const OPERATOR = (text: string) => ({ source: 'operator' as const, text: { en: text } });
const CATEGORIES = en['productEditor.section.categories']!;
const WINDOW = en['productEditor.field.publishWindow']!;
/** The kit's way from a global-only field to Global, as the `core` bundle words it. */
const CORE = shippedCoreBundle('en').core as Record<string, string>;
const EDIT_AT_GLOBAL = CORE['scopedField.editAt']!.replace('{scope}', CORE['scopedField.scope.global']!);

async function open(query: string, forms: EffectiveFormsResponse, withSlot = false): Promise<void> {
  handed.clear();
  before.length = 0;
  setUpEditorApi({ read, extra: categories });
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

const section = (): Promise<HTMLElement> => screen.findByRole('region', { name: CATEGORIES });

/** The field's own element within the section. */
const fieldOf = (region: HTMLElement): HTMLElement => region.querySelector<HTMLElement>('[data-field="product:categoryIds"]')!;

/**
 * The field's control under the label `name`: at Global the editor's tree picker, a labelled group
 * holding a checkbox per category; below Global the Global categories, named, read-only.
 */
async function expectControl(region: HTMLElement, scope: ScopeRef, name: string): Promise<void> {
  if (scope.level === 'global') {
    const picker = await within(region).findByRole('group', { name });
    expect(await within(picker).findByRole('checkbox', { name: /Tools/ })).toBeInTheDocument();
  } else {
    const names = await within(region).findByRole('textbox', { name });
    expect(names).toHaveAttribute('readonly');
    await waitFor(() => expect(names).toHaveValue('Drills'));
  }
}

afterEach(() => cleanup());

describe('the Categories section renders the declared form product.edit, at every scope (193 T062)', () => {
  for (const [label, query, scope] of SCOPES) {
    describe(`at ${label}`, () => {
      it('a label override relabels the field, the section keeping its own heading', async () => {
        await open(query, editForm({ categories: { label: OPERATOR('Shop navigation') } }));
        const region = await section();
        await expectControl(region, scope, 'Shop navigation');
        expect(within(region).getByText('Shop navigation', { selector: 'label' })).toBeInTheDocument();
        expect(within(region).queryByText(CATEGORIES, { selector: 'label' })).toBeNull();
        expect(within(region).getByRole('heading', { name: CATEGORIES })).toBeInTheDocument();
      });

      it('a help override gives the field a help tip at Global, naming the field; below it, the global-only view shows none, as before', async () => {
        await open(query, editForm({ categories: { help: OPERATOR('The ERP assigns the main category.') } }));
        const region = await section();
        if (scope.level === 'global') {
          const tip = await within(region).findByRole('button', { name: `More information ${CATEGORIES}` });
          tip.click();
          expect(await within(region).findByText('The ERP assigns the main category.')).toBeInTheDocument();
        } else {
          // A global-only field outside Global is the kit's locked view, which carries no help tip of any origin.
          await expectControl(region, scope, CATEGORIES);
          expect(within(region).queryByRole('button', { name: `More information ${CATEGORIES}` })).toBeNull();
        }
      });

      it('a position override places a field of another section in Categories, before the categories', async () => {
        await open(query, editForm({ window: { section: 'categories', order: -1 } }));
        const region = await section();
        const window = await within(region).findByText(WINDOW);
        const categoriesLabel = within(region).getByText(CATEGORIES, { selector: 'label' });
        expect(window.compareDocumentPosition(categoriesLabel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        // It left Availability.
        const availability = screen.getByRole('region', { name: en['productEditor.section.availability']! });
        expect(within(availability).queryByText(WINDOW)).toBeNull();
      });

      it('a hidden override removes the field, and with it the section, which holds nothing else; the sections around it stay', async () => {
        await open(query, editForm({ categories: { hidden: true } }));
        await screen.findByRole('region', { name: en['productEditor.section.availability']! });
        await waitFor(() => expect(screen.queryByRole('region', { name: CATEGORIES })).toBeNull());
        expect(screen.queryByRole('heading', { name: CATEGORIES })).toBeNull();
        expect(document.querySelector('[data-field="product:categoryIds"]')).toBeNull();
        expect(screen.getByRole('region', { name: en['productEditor.section.identity']! })).toBeInTheDocument();
        // The field's notes go with it, its `product.editor.field.after` mount included; the other mounts stay.
        await waitFor(() => expect(screen.getByTestId('zone-description')).toBeInTheDocument());
        expect(screen.getByTestId('zone-name')).toBeInTheDocument();
        expect(screen.queryByTestId('zone-categories')).toBeNull();
      });

      it('a read-only override locks the field on top of the scope rules', async () => {
        await open(query, editForm({ categories: { readOnly: true } }));
        const region = await section();
        const names = await within(region).findByRole('textbox', { name: CATEGORIES });
        expect(names).toHaveAttribute('readonly');
        // The Global categories, named from the tree, as the read-only picker shows them.
        await waitFor(() => expect(names).toHaveValue('Drills'));
        expect(within(region).queryByRole('group', { name: CATEGORIES })).toBeNull();
        expect(within(region).queryByRole('checkbox')).toBeNull();
        // Below Global the locked field no longer offers its way to Global.
        expect(within(fieldOf(region)).queryByRole('button', { name: EDIT_AT_GLOBAL })).toBeNull();
      });

      it('with no override, below Global the field keeps its way to Global (the read-only lock above is the override’s)', async () => {
        await open(query, editForm());
        const region = await section();
        await expectControl(region, scope, CATEGORIES);
        if (scope.level !== 'global') expect(within(fieldOf(region)).getByRole('button', { name: EDIT_AT_GLOBAL })).toBeInTheDocument();
      });

      it('a module’s slot field sits at its anchor, after the categories, inside the section', async () => {
        await open(query, editForm(), true);
        const region = await section();
        const slot = await within(region).findByTestId('slot-erp-taxonomy');
        const categoriesLabel = within(region).getByText(CATEGORIES, { selector: 'label' });
        expect(categoriesLabel.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        // Slot values are the product's, written at Global: below it the section says so.
        if (scope.level === 'global') expect(within(region).queryByTestId('product-slot-global-note')).toBeNull();
        else expect(within(region).getByTestId('product-slot-global-note')).toBeInTheDocument();
      });

      it('a hidden categories field leaves the section shown for a slot anchored in it', async () => {
        await open(query, editForm({ categories: { hidden: true } }), true);
        const region = await section();
        expect(await within(region).findByTestId('slot-erp-taxonomy')).toBeInTheDocument();
        expect(fieldOf(region)).toBeNull();
      });
    });
  }
});

describe('the paid-module zones after the swap: the same names, the same places, the same props (193 T063, FR-122, P-2)', () => {
  for (const [label, query, scope] of SCOPES) {
    for (const [overrides, what] of [
      [{}, 'with no override'],
      [{ categories: { label: OPERATOR('Shop navigation'), help: OPERATOR('Set by the ERP.') } }, 'with label and help overrides on the section'],
      [{ categories: { readOnly: true } }, 'with the categories read-only'],
    ] as const) {
      it(`at ${label}, ${what}`, async () => {
        await open(query, editForm(overrides as Record<string, Partial<EffectiveField>>));
        const region = await section();
        const atGlobal = scope.level === 'global';
        const mounts: ReadonlyArray<readonly [string, string]> = [
          ['name', 'pf-name'],
          ['description', 'pf-description'],
          // Below Global the global-only field renders without its notes, so without its mount, as before.
          ...(atGlobal ? [['categories', 'pf-product-categoryIds'] as const] : []),
        ];
        for (const [fieldPath] of mounts) {
          await waitFor(() => expect(screen.getByTestId(`zone-${fieldPath}`), fieldPath).toBeInTheDocument());
        }
        await waitFor(() => expect(screen.getByTestId('zone-details-before')).toBeInTheDocument());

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
        // The categories mount sits in the Categories section, and is its only zone.
        expect(region.querySelectorAll('[data-zone]')).toHaveLength(atGlobal ? 1 : 0);
        if (atGlobal) expect(region.contains(screen.getByTestId('zone-categories'))).toBe(true);
        const sessions = new Set([...handed.values()].map((props) => props.saveSession.sessionId));
        expect(sessions.size).toBe(1);

        // `product.editor.details.before`: once, before the section, with its two props.
        expect(document.querySelectorAll('[data-zone="product.editor.details.before"]')).toHaveLength(1);
        expect(screen.getByTestId('zone-details-before').compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        const last = before[before.length - 1]!;
        expect(Object.keys(last).sort()).toEqual(['productId', 'saveSession']);
        expect(last['productId']).toBe(PRODUCT_ID);
        expect((last['saveSession'] as { sessionId: string }).sessionId).toBe([...sessions][0]);
      });
    }
  }
});
