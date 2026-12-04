import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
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
import { ApiError, EffectiveFormsProvider } from '@endora-commerce/admin-kit/lib';
import { BASE, CH_RETAIL, PRODUCT_ID, VALID_SCOPES, en, renderEditor, scopedField, scopedValuesResponse, setUpEditorApi } from './product-editor-harness';

/**
 * `specs/193-admin-form-extensions/` WP-P3, T062 / T063 (FR-121, FR-122;
 * `contracts/product-editor-adoption.md` §2 P-2, §3) — the product editor's
 * *Availability* section (`status`, `audience`, `window`) renders through the
 * declared form `product.edit`, so what a deployment declares reaches it with
 * no edit under `packages/modules/catalog/`, at Global, Channel and Channel ×
 * language alike (an override is presentation, and applies at every scope):
 *
 * - a label override relabels the field;
 * - a help override replaces the field's help tip;
 * - a hidden override removes the field, and a section left with none goes;
 * - a read-only override locks the field on top of the editor's own scope
 *   rules — no editable control and no "Use value from …" choice;
 * - a module's slot field sits at its anchor inside the section.
 *
 * And the zones the four PIM modules contribute to are where they were, under
 * the same names and with the same props, overrides applied to the section or
 * not: the section mounts no zone of its own (it never had one), and
 * `product.editor.field.after` still renders on the Details tab exactly where it
 * did — after the name and the description at every scope, and after the
 * categories at Global (a global-only field, whose notes show at Global alone),
 * inside each field's notes, with `productId`, `fieldPath`, `scope`,
 * `languageCodes: null` and the editor's `saveSession` — and
 * `product.editor.details.before` once, before every section, with `productId`
 * and `saveSession` (as the T052 snapshot records them).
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

/** What each `product.editor.field.after` mount was handed, by `fieldPath`, and how often it rendered. */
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
  return <input {...props.control} data-testid="slot-erp-channel" value={props.value ?? ''} readOnly={props.readOnly} onChange={(event): void => props.onChange(event.target.value)} />;
}

const SLOT: AdminFieldContribution = {
  fieldSet: 'product',
  forms: [PRODUCT_FORMS.edit.id],
  key: 'erpListing',
  type: 'string',
  anchor: { field: 'status', position: 'after' },
  weight: 0,
  labelKey: 'slot.erpListing',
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

/** A field's view at a scope: its own value at Global, the inherited one below. */
function at<T>(scope: ScopeRef, value: T | null, over: Partial<ScopedFieldView<T>> = {}): ScopedFieldView<T> {
  if (scope.level === 'global') return scopedField<T>(value, over);
  return scopedField<T>(value, { source: 'inherited_global', inheritedValue: { value, level: 'G' }, ...over });
}

/** The channel-level fields (audience, window) are offered at Global and Channel; Channel × language shows them as the channel's. */
function read(scope: ScopeRef, status: 'active' | 'inactive' = 'active') {
  return scopedValuesResponse({
    scope,
    version: '3',
    validScopes: VALID_SCOPES,
    fields: {
      name: at(scope, 'Drill', { required: true }),
      description: at<string>(scope, 'A cordless drill.'),
      status: at<'active' | 'inactive'>(scope, status),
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
const STATUS = en['productEditor.field.status']!;
const VISIBILITY = en['productEditor.field.visibility']!;
const WINDOW = en['productEditor.field.publishWindow']!;
const AVAILABILITY = en['productEditor.section.availability']!;

interface OpenOptions {
  /** The status the product holds at every scope. */
  readonly status?: 'active' | 'inactive';
  /** The slot values' read (`?extensions=`) answers with a failure. */
  readonly slotReadFails?: boolean;
}

async function open(query: string, forms: EffectiveFormsResponse, withSlot = false, options: OpenOptions = {}): Promise<void> {
  handed.clear();
  before.length = 0;
  setUpEditorApi({
    read: (scope) => read(scope, options.status),
    extra: (path) =>
      options.slotReadFails === true && path.startsWith(`${BASE}?extensions=`)
        ? Promise.reject(new ApiError(500, { error: { code: 'INTERNAL', message: 'INTERNAL' } } as never))
        : undefined,
  });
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

const availability = (): Promise<HTMLElement> => screen.findByRole('region', { name: AVAILABILITY });

afterEach(() => cleanup());

describe('the Availability section renders the declared form product.edit, at every scope (193 T062)', () => {
  for (const [label, query, scope] of SCOPES) {
    describe(`at ${label}`, () => {
      it('a label override relabels the field, and leaves the others alone', async () => {
        await open(query, editForm({ status: { label: OPERATOR('Sales state') }, audience: { label: OPERATOR('Who sees it') } }));
        const section = await availability();
        expect(await within(section).findByText('Sales state')).toBeInTheDocument();
        expect(within(section).queryByText(STATUS)).toBeNull();
        // At Global the status is the editor's own select, named by the override; below, it is inherited until overridden.
        if (scope.level === 'global') expect(within(section).getByRole('combobox', { name: 'Sales state' })).toBeInTheDocument();
        expect(within(section).getByText('Who sees it')).toBeInTheDocument();
        expect(within(section).queryByText(VISIBILITY)).toBeNull();
        expect(within(section).getByText(WINDOW)).toBeInTheDocument();
        if (scope.level !== 'global') {
          // The scope choice names the field by its effective label too.
          expect(within(section).getByRole('checkbox', { name: /for Sales state$/ })).toBeInTheDocument();
        }
      });

      it('a help override replaces the field’s help tip, naming the field', async () => {
        await open(query, editForm({ status: { help: OPERATOR('The ERP feed sets the status; change it there.') } }));
        const section = await availability();
        const tip = await within(section).findByRole('button', { name: `More information ${STATUS}` });
        tip.click();
        expect(await within(section).findByText('The ERP feed sets the status; change it there.')).toBeInTheDocument();
        expect(within(section).queryByText(en['productEditor.field.status.helpTip']!)).toBeNull();
      });

      it('a hidden override removes the field, and nothing else', async () => {
        await open(query, editForm({ status: { hidden: true } }));
        const section = await availability();
        await within(section).findByText(WINDOW);
        expect(within(section).queryByRole('combobox', { name: STATUS })).toBeNull();
        expect(within(section).getByText(VISIBILITY)).toBeInTheDocument();
      });

      it('a section whose every field is hidden is not shown at all', async () => {
        await open(query, editForm({ status: { hidden: true }, audience: { hidden: true }, window: { hidden: true } }));
        // The sections around it still render.
        expect(await screen.findByRole('region', { name: en['productEditor.section.categories']! })).toBeInTheDocument();
        expect(screen.queryByRole('region', { name: AVAILABILITY })).toBeNull();
      });

      it('a read-only override locks the field on top of the scope rules: no editable control, no scope choice', async () => {
        await open(query, editForm({ status: { readOnly: true } }));
        const section = await availability();
        // Locked: the read-only presentation of the select, and no choice of scope for it.
        await waitFor(() => expect(within(section).queryByRole('combobox', { name: STATUS })).toBeNull());
        expect(within(section).getByRole('textbox', { name: STATUS })).toHaveAttribute('readonly');
        expect(within(section).queryByRole('checkbox', { name: new RegExp(`for ${STATUS}$`) })).toBeNull();
        // The visibility is not locked: where it is offered it stays editable.
        if (scope.level === 'global') expect(within(section).getByRole('combobox', { name: VISIBILITY })).toBeInTheDocument();
        if (scope.level === 'channel') expect(within(section).getByRole('checkbox', { name: new RegExp(`for ${VISIBILITY}$`) })).toBeInTheDocument();
      });

      it('a module’s slot field sits at its anchor, after Status and before Visibility, inside the section', async () => {
        await open(query, editForm(), true);
        const section = await availability();
        const slot = await within(section).findByTestId('slot-erp-channel');
        const status = within(section).getByText(STATUS);
        const visibility = within(section).getByText(VISIBILITY);
        expect(status.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(slot.compareDocumentPosition(visibility) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        // Slot values are the product's, written at Global: below it the section says so.
        if (scope.level === 'global') expect(within(section).queryByTestId('product-slot-global-note')).toBeNull();
        else expect(within(section).getByTestId('product-slot-global-note')).toBeInTheDocument();
      });
    });
  }
});

/**
 * Issue #2114 (follow-up of #2093; `field-rules.md` §1, §6) — a deployment's tightened `status`
 * (`validation.options`) is what the select offers: a value the rule refuses is not a choice. The
 * value the field holds is kept in the list while it is selected, so the select never misstates it.
 */
describe('a tightened status offers only the values the rule allows (issue #2114)', () => {
  const ACTIVE = en['productEditor.statusValue.active']!;
  const INACTIVE = en['productEditor.statusValue.inactive']!;
  const offered = (select: HTMLElement): string[] => within(select).getAllByRole('option').map((option) => option.textContent ?? '');

  it('does not offer a value the rule refuses', async () => {
    await open('scope=global', editForm({ status: { validation: { options: ['inactive'] } } }), false, { status: 'inactive' });
    const select = await within(await availability()).findByRole('combobox', { name: STATUS });
    expect(offered(select)).toEqual([INACTIVE]);
  });

  it('keeps the value the field holds while it is selected, and offers nothing else the rule refuses', async () => {
    await open('scope=global', editForm({ status: { validation: { options: ['inactive'] } } }), false, { status: 'active' });
    const select = await within(await availability()).findByRole('combobox', { name: STATUS });
    expect(select).toHaveValue('active');
    expect(offered(select)).toEqual([ACTIVE, INACTIVE]);
    fireEvent.change(select, { target: { value: 'inactive' } });
    await waitFor(() => expect(offered(select)).toEqual([INACTIVE]));
  });

  it('offers every status with no rule', async () => {
    await open('scope=global', editForm(), false, { status: 'inactive' });
    const select = await within(await availability()).findByRole('combobox', { name: STATUS });
    expect(offered(select)).toEqual([ACTIVE, INACTIVE]);
  });
});

/**
 * Issue #2114 (follow-up of #2093, FR-127) — the notice that the slot values could not be read is
 * said in the section that holds the slot field, with its retry, and not in *Content*.
 */
describe('a failed slot read is said in the Availability section when it holds the slot (issue #2114)', () => {
  it('shows the alert inside Availability and nowhere else', async () => {
    await open('scope=global', editForm(), true, { slotReadFails: true });
    const section = await availability();
    const alert = await within(section).findByTestId('product-slot-read-error');
    expect(alert).toHaveTextContent(en['productEditor.slots.readFailed']!);
    expect(within(alert).getByRole('button', { name: en['productEditor.reference.retry']! })).toBeInTheDocument();
    expect(screen.getAllByTestId('product-slot-read-error')).toHaveLength(1);
    expect(within(screen.getByRole('region', { name: en['productEditor.section.content']! })).queryByTestId('product-slot-read-error')).toBeNull();
    expect(within(section).getByTestId('slot-erp-channel')).toHaveAttribute('readonly');
  });
});

describe('the paid-module zones after the swap: the same names, the same places, the same props (193 T063, FR-122, P-2)', () => {
  for (const [label, query, scope] of SCOPES) {
    for (const [overrides, what] of [
      [{}, 'with no override'],
      [{ status: { label: OPERATOR('Sales state'), readOnly: true }, audience: { hidden: true }, window: { help: OPERATOR('Set by the ERP.') } }, 'with label, read-only, hidden and help overrides on the section'],
    ] as const) {
      it(`at ${label}, ${what}`, async () => {
        await open(query, editForm(overrides as Record<string, Partial<EffectiveField>>));
        const section = await availability();
        // Where the T052 snapshot records the mounts: the categories' at Global only.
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
        // The Content zones come before the section, the Categories zone after it.
        expect(screen.getByTestId('zone-description').compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        if (scope.level === 'global') expect(section.compareDocumentPosition(screen.getByTestId('zone-categories')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        // One editor, one save session, handed to every mount.
        const sessions = new Set([...handed.values()].map((props) => props.saveSession.sessionId));
        expect(sessions.size).toBe(1);

        // `product.editor.details.before`: once, before every section, with its two props.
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
