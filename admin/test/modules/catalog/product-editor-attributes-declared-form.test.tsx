import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  PRODUCT_FORMS,
  type AdminFieldContribution,
  type EffectiveField,
  type EffectiveFormsResponse,
  type EffectiveMember,
  type FieldSlotProps,
  type ProductEditorFieldZoneProps,
  type ScopeRef,
} from '@endora-commerce/contracts';
import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { ApiError, EffectiveFormsProvider } from '@endora-commerce/admin-kit/lib';
import { CH_RETAIL, PRODUCT_ID, VALID_SCOPES, api, en, renderEditor, scopedField, scopedValuesResponse, setUpEditorApi } from './product-editor-harness';

/**
 * `specs/193-admin-form-extensions/` WP-P7a, T065e (FR-123; D-300.82 to D-300.89;
 * `contracts/product-editor-adoption.md` §3.1) — the product editor's *Attributes* tab renders
 * the declared form `product.edit`'s section `attributes`, whose one key is the attribute family
 * `attributeValues.*`. Its renderer is the attribute grid, with each member an `EditorField` at
 * `attribute:<code>` and its `product.editor.field.after` mount as before. What a deployment or an
 * operator declares on a member (`forms[].members`) reaches it with no edit under
 * `packages/modules/catalog/`, at Global, Channel and Channel × language alike:
 *
 * - a member's label and help are overridden, and only that member's;
 * - a member's position orders it among its siblings (`declaredFamilyMembers`, D-300.85);
 * - a member outside this product's attribute set is dormant: nothing renders, no notice, and the
 *   one lookup that tells it apart from a removed attribute answers that it exists (D-300.86);
 * - a member, or an anchor, whose attribute no longer exists (`404`) is ignored with a notice line
 *   naming its code; a lookup that fails otherwise says nothing (D-300.87);
 * - the family's own label and help are the grid's heading and description (D-300.89);
 * - the family moved to another tab stays here, with the kept line (D-300.82);
 * - a slot anchored on a member renders after the last Details field, with the Details notice.
 *
 * That the tab is otherwise unchanged with no override and no slot (P-1) is
 * `ProductEditor.adoption-snapshot.test.tsx` (T052), held unedited.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { api: double } = await import('./product-editor-api-double');
  return { ...actual, apiClient: double };
});

const { ProductEditor } = await import('../../../../packages/modules/catalog/src/admin/pages/ProductEditor');

const ZONE_MODULE = 'pim_probe';
const SLOT_MODULE = 'acme_pim';

/** What each `product.editor.field.after` mount was handed, by `fieldPath`. */
const handed = new Map<string, ProductEditorFieldZoneProps>();

function FieldZoneProbe(props: ProductEditorFieldZoneProps): ReactNode {
  handed.set(props.fieldPath, props);
  return <span data-testid={`zone-${props.fieldPath}`} data-zone="product.editor.field.after" />;
}

function SlotInput(props: FieldSlotProps<string>): ReactNode {
  return <input {...props.control} data-testid="slot-after-color" value={props.value ?? ''} readOnly={props.readOnly} onChange={(event): void => props.onChange(event.target.value)} />;
}

const SLOT: AdminFieldContribution = {
  fieldSet: 'product',
  forms: [PRODUCT_FORMS.edit.id],
  key: 'afterColor',
  type: 'string',
  anchor: { field: 'attributeValues.color', position: 'after' },
  weight: 0,
  labelKey: 'slot.afterColor',
  component: () => Promise.resolve({ default: SlotInput }),
};

const CONTRIBUTIONS: AdminContributions = {
  zones: [zoneComponent('product.editor.field.after', () => Promise.resolve({ default: FieldZoneProbe as never }))],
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

const member = (code: string, extra: Partial<EffectiveMember> = {}): EffectiveMember => ({
  key: `attributeValues.${code}`,
  family: 'attributeValues.*',
  overriddenBy: [],
  operatorKinds: [],
  ...extra,
});

/** `product.edit` in its declared place, with `extra` applied to the named fields, and the members served. */
function editForm(members: EffectiveMember[] | undefined, extra: Record<string, Partial<EffectiveField>> = {}): EffectiveFormsResponse {
  let order = 0;
  const fields = PRODUCT_FORMS.edit.sections.flatMap((section) => section.keys.map((key) => field(key, section.key, order++, extra[key] ?? {})));
  return { forms: [{ id: PRODUCT_FORMS.edit.id, fieldSet: 'product', fields, ...(members === undefined ? {} : { members }) }] };
}

const LABELS: Record<string, string> = { color: 'Color', size: 'Size', weight: 'Weight' };

function attr(key: string) {
  return {
    key,
    label: { 'en-US': LABELS[key]! },
    valueType: 'string',
    isRequired: false,
    view: scopedField<unknown>(`${key} value`, { source: 'inherited_global', levels: ['G', 'C', 'CL'] }),
  };
}

function read(scope: ScopeRef) {
  return scopedValuesResponse({ scope, version: '4', validScopes: VALID_SCOPES, attributes: ['color', 'size', 'weight'].map(attr) });
}

const SCOPES: ReadonlyArray<[string, string]> = [
  ['Global', 'scope=global'],
  ['Channel', `scope=channel&channel=${CH_RETAIL}`],
  ['Channel × language', `scope=cl&channel=${CH_RETAIL}&language=pl-PL`],
];

const OPERATOR = (text: string) => ({ source: 'operator' as const, text: { en: text } });
const ATTRIBUTES_TAB = en['productEditor.tab.attributes']!;
const DETAILS_TAB = en['productEditor.tab.details']!;
const CATEGORIES = en['productEditor.section.categories']!;
const NOTICE = 'product-form-layout-notice';
const ATTRIBUTES_PATH = '/api/v1/admin/catalog/attributes/';

const missingLine = (code: string): string => en['productEditor.formLayout.memberMissing']!.replace('{key}', code);
const anchorLine = (label: string, code: string): string =>
  en['productEditor.formLayout.memberAnchorMissing']!.replace('{field}', label).replace('{key}', code);
const keptLine = (label: string, section: string): string =>
  en['productEditor.formLayout.keptOnTab']!.replace('{field}', label).replace('{section}', section);
const slotLine = (label: string, section: string): string =>
  en['productEditor.formLayout.slotOnDetails']!.replace('{field}', label).replace('{section}', section);

/** The lookups of an attribute by code: the GETs on `…/attributes/:code`. */
const lookups = (): string[] =>
  api.get.mock.calls.map(([path]) => path as string).filter((path) => path.startsWith(ATTRIBUTES_PATH) && !path.includes('/options'));

/** How each attribute code the lookup asks about answers: 200, 404 or 500. */
type Answers = Record<string, 200 | 404 | 500>;

async function open(query: string, forms: EffectiveFormsResponse, options: { answers?: Answers; tab?: 'attributes' | 'details'; withSlot?: boolean } = {}): Promise<void> {
  handed.clear();
  const answers = options.answers ?? {};
  setUpEditorApi({
    read,
    extra: (path) => {
      if (!path.startsWith(ATTRIBUTES_PATH) || path.includes('/options')) return undefined;
      const code = decodeURIComponent(path.slice(ATTRIBUTES_PATH.length));
      const status = answers[code] ?? 200;
      if (status === 200) return { data: { id: `id-${code}`, key: code } };
      throw new ApiError(status, { error: { code: status === 404 ? 'NOT_FOUND' : 'INTERNAL', message: `HTTP ${String(status)}` } });
    },
  });
  function Editor(): ReactNode {
    return (
      <EffectiveFormsProvider initial={forms}>
        <ProductEditor />
      </EffectiveFormsProvider>
    );
  }
  renderEditor(Editor, {
    url: `/catalog/products/${PRODUCT_ID}?${query}&tab=${options.tab ?? 'attributes'}`,
    contributions: REGISTRY(options.withSlot ?? false),
    present: [ZONE_MODULE, ...(options.withSlot === true ? [SLOT_MODULE] : [])],
  });
  await screen.findByRole('tab', { name: DETAILS_TAB });
  if ((options.tab ?? 'attributes') === 'attributes') await screen.findByRole('textbox', { name: new RegExp(`^(${LABELS.weight!}|Mass)`) });
  else await screen.findByRole('region', { name: en['productEditor.section.content']! });
}

const before = (a: Node, b: Node): boolean => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

/** The attribute inputs in document order, by accessible name. */
const attributeOrder = (): string[] =>
  ['color', 'size', 'weight']
    .map((code) => document.querySelector<HTMLElement>(`[data-field="attribute:${code}"]`)!)
    .sort((a, b) => (before(a, b) ? -1 : 1))
    .map((element) => element.getAttribute('data-field')!.slice('attribute:'.length));

afterEach(() => cleanup());

describe('the Attributes tab renders the declared form product.edit’s attribute family, at every scope (193 T065e)', () => {
  for (const [label, query] of SCOPES) {
    describe(`at ${label}`, () => {
      it('a member’s label and help are overridden, and only that member’s', async () => {
        await open(query, editForm([member('color', { label: OPERATOR('Shade'), help: OPERATOR('The shade on the label.') })]));
        expect(await screen.findByRole('textbox', { name: /^Shade/ })).toBeInTheDocument();
        expect(screen.queryByRole('textbox', { name: /^Color/ })).toBeNull();
        const tip = screen.getByRole('button', { name: 'More information Shade' });
        tip.click();
        expect(await screen.findByText('The shade on the label.')).toBeInTheDocument();
        expect(screen.getByRole('textbox', { name: /^Size/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'More information Size' })).toBeNull();
        expect(lookups()).toEqual([]);
      });

      it('size placed after weight renders after it, the others in set order', async () => {
        await open(query, editForm([member('size', { position: { module: 'custom_fields', after: 'attributeValues.weight' } })]));
        expect(attributeOrder()).toEqual(['color', 'weight', 'size']);
        expect(screen.queryByTestId(NOTICE)).toBeNull();
      });

      it('keeps every member’s product.editor.field.after mount, with the same props', async () => {
        await open(query, editForm([member('size', { position: { module: 'custom_fields', before: 'attributeValues.color' }, label: OPERATOR('Dimensions') })]));
        await waitFor(() => expect(handed.size).toBe(3));
        for (const code of ['color', 'size', 'weight']) {
          const props = handed.get(`attributeValues.${code}`)!;
          expect(Object.keys(props).sort(), code).toEqual(['fieldPath', 'languageCodes', 'productId', 'saveSession', 'scope']);
          expect(props, code).toMatchObject({ productId: PRODUCT_ID, fieldPath: `attributeValues.${code}`, languageCodes: null });
          const zone = screen.getByTestId(`zone-attributeValues.${code}`);
          expect(document.querySelector(`[data-field="attribute:${code}"]`)!.contains(zone), code).toBe(true);
        }
      });

      it('a member outside the product’s set but defined renders nothing and shows no notice', async () => {
        await open(query, editForm([member('finish', { label: OPERATOR('Finish') })]), { answers: { finish: 200 } });
        await waitFor(() => expect(lookups()).toEqual([`${ATTRIBUTES_PATH}finish`]));
        expect(screen.queryByRole('textbox', { name: /^Finish/ })).toBeNull();
        expect(screen.queryByTestId(NOTICE)).toBeNull();
      });

      it('a member answered 404 is asked about once in the session, with a notice line naming its code', async () => {
        await open(query, editForm([member('gone', { label: OPERATOR('Gone') })]), { answers: { gone: 404 } });
        const notice = await screen.findByTestId(NOTICE);
        expect(within(notice).getByText(en['productEditor.formLayout.membersIgnored']!)).toBeInTheDocument();
        expect(within(notice).getByText(missingLine('gone'))).toBeInTheDocument();
        expect(notice).not.toHaveAttribute('role');
        fireEvent.click(screen.getByRole('tab', { name: DETAILS_TAB }));
        await screen.findByRole('region', { name: en['productEditor.section.content']! });
        expect(screen.queryByTestId(NOTICE)).toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: ATTRIBUTES_TAB }));
        expect(within(await screen.findByTestId(NOTICE)).getByText(missingLine('gone'))).toBeInTheDocument();
        expect(lookups()).toEqual([`${ATTRIBUTES_PATH}gone`]);
      });

      it('an anchor answered 404 leaves the member in its set order, with a notice line', async () => {
        await open(query, editForm([member('color', { position: { module: 'acme', after: 'attributeValues.gone' } })]), { answers: { gone: 404 } });
        const notice = await screen.findByTestId(NOTICE);
        expect(within(notice).getByText(anchorLine(LABELS.color!, 'gone'))).toBeInTheDocument();
        expect(attributeOrder()).toEqual(['color', 'size', 'weight']);
      });

      it('a lookup that fails with 500 shows no notice', async () => {
        await open(query, editForm([member('gone', { label: OPERATOR('Gone') })]), { answers: { gone: 500 } });
        await waitFor(() => expect(lookups()).toEqual([`${ATTRIBUTES_PATH}gone`]));
        expect(screen.queryByTestId(NOTICE)).toBeNull();
      });

      it('the family’s label and help render a heading and a description above the grid', async () => {
        await open(query, editForm(undefined, { 'attributeValues.*': { label: OPERATOR('Specifications'), help: OPERATOR('What the datasheet says.') } }));
        const heading = await screen.findByRole('heading', { name: 'Specifications' });
        const description = screen.getByText('What the datasheet says.');
        const color = screen.getByRole('textbox', { name: /^Color/ });
        expect(before(heading, description)).toBe(true);
        expect(before(description, color)).toBe(true);
      });

      it('with neither the family’s label nor help, nothing is added above the grid', async () => {
        await open(query, editForm(undefined));
        const panel = screen.getByRole('tabpanel');
        expect(within(panel).queryByRole('heading')).toBeNull();
      });

      it('the family moved to Content stays on Attributes, with the kept line', async () => {
        await open(query, editForm(undefined, { 'attributeValues.*': { section: 'content', order: 3 } }));
        const notice = await screen.findByTestId(NOTICE);
        expect(within(notice).getByText(keptLine(ATTRIBUTES_TAB, en['productEditor.section.content']!))).toBeInTheDocument();
        expect(screen.getByRole('textbox', { name: /^Color/ })).toBeInTheDocument();
      });

      it('a slot anchored on a member renders after the last Details field, with the Details notice', async () => {
        await open(query, editForm(undefined), { tab: 'details', withSlot: true });
        const slot = await screen.findByTestId('slot-after-color');
        const categories = screen.getByRole('region', { name: CATEGORIES });
        expect(categories.contains(slot)).toBe(true);
        const lastField = categories.querySelector('[data-field="product:categoryIds"]')!;
        expect(before(lastField, slot)).toBe(true);
        const notice = screen.getByTestId(NOTICE);
        const slotLabel = document.querySelector(`label[for="${slot.id}"]`)!.textContent!.trim();
        expect(within(notice).getByText(slotLine(slotLabel, ATTRIBUTES_TAB))).toBeInTheDocument();
      });
    });
  }
});

/**
 * T113 (WP-P7b, D-300.88): a member's rule is the server's. A `422 FIELD_RULE_VIOLATION` the save
 * answers at `attributeValues.<code>` is shown on that member's field, `attribute:<code>`
 * (`editorFieldPathOf`), with the server's sentence, and the change is kept. The editor checks
 * nothing on the client for a member, as it checks nothing for `name` (WP-P2): no new path.
 */
describe('a member’s field-rule refusal is shown on the member (193 T113)', () => {
  const SENTENCE = 'Use at most 12 characters.';
  const refusal = (path: string) =>
    new ApiError(422, { error: { code: 'FIELD_RULE_VIOLATION', message: 'A field breaks a rule.', details: [{ path, code: 'too_long', params: { limit: 12 }, message: SENTENCE }] } } as never);

  for (const [label, query] of SCOPES) {
    it(`at ${label}, on attribute:color, keeping the change`, async () => {
      await open(query, editForm([member('color', { validation: { maxLength: 12 } })]));
      api.put.mockRejectedValue(refusal('attributeValues.color'));
      const color = screen.getByRole('textbox', { name: /^Color/ });
      fireEvent.change(color, { target: { value: 'A very long shade of red' } });
      // No client check: the save is sent, and the refusal is the server's.
      fireEvent.click(screen.getByRole('button', { name: /^Save 1 change/ }));
      await waitFor(() => expect(color).toHaveAttribute('aria-invalid', 'true'));
      expect(color).toHaveAccessibleDescription(expect.stringContaining(SENTENCE));
      expect(color).toHaveValue('A very long shade of red');
      expect(screen.getByRole('textbox', { name: /^Size/ })).not.toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByTestId('product-save-error')).toHaveTextContent(en['productEditor.save.error.fields.one']!.replace('{count}', '1'));
    });
  }

  it('a refusal at a path the editor does not render stays a form-level message', async () => {
    await open('scope=global', editForm(undefined));
    api.put.mockRejectedValue(refusal('attributeValues.finish'));
    fireEvent.change(screen.getByRole('textbox', { name: /^Color/ }), { target: { value: 'Red' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save 1 change/ }));
    expect(await screen.findByTestId('product-save-error')).toHaveTextContent('A field breaks a rule.');
    expect(screen.getByRole('textbox', { name: /^Color/ })).not.toHaveAttribute('aria-invalid', 'true');
  });
});
