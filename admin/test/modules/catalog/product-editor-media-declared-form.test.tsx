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
  type ScopedValuesResponse,
} from '@endora-commerce/contracts';
import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { EffectiveFormsProvider } from '@endora-commerce/admin-kit/lib';
import { BASE, CH_RETAIL, IMMEDIATE_BADGE, PRODUCT_ID, VALID_SCOPES, api, currentSearch, en, renderEditor, scopedField, scopedValuesResponse, setUpEditorApi } from './product-editor-harness';

/**
 * `specs/193-admin-form-extensions/` WP-P6, T062 / T063 (FR-121, FR-122, FR-128; D-300.81,
 * D-300.82; `contracts/product-editor-adoption.md` §2 P-2, §3) — the product editor's *Media &
 * files* tab renders the declared form `product.edit`'s section `media` (`gallery`,
 * `attachments`). Each key is a composite rendered as a whole section, so its renderer is the
 * section's own component, its `product.editor.field.after` mount before it, unchanged (D-300.81).
 * What a deployment declares reaches it with no edit under `packages/modules/catalog/`, at Global,
 * Channel and Channel × language alike:
 *
 * - a label override replaces the section's heading text, a help override is its description line;
 * - a hidden key removes its section and its mount; both hidden, the tab goes, and `?tab=media`
 *   opens Details;
 * - a position orders the two sections;
 * - a position is honoured only inside the tab of the field's declared section (D-300.82): a field
 *   moved across tabs keeps its declared place, with a notice, and a slot laid out on Media
 *   renders after the last Details field, with the notice — the regression of a field that a move
 *   onto Media made vanish;
 * - the add, remove and reorder actions still apply immediately under an override.
 *
 * That the tab is otherwise unchanged with no override and no slot (P-1) is
 * `ProductEditor.adoption-snapshot.test.tsx` (T052), held unedited.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { api: double } = await import('./product-editor-api-double');
  return { ...actual, apiClient: double };
});

// The asset library is not this test's subject: picking hands the gallery one asset.
vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>('@endora-commerce/admin-kit/components');
  return {
    ...actual,
    AssetPicker: ({ onSelect }: { onSelect(asset: { id: string; filename: string }): void }): ReactNode => (
      <button type="button" onClick={(): void => onSelect({ id: NEW_ASSET, filename: 'top.jpg' })}>
        pick stub
      </button>
    ),
  };
});

const { ProductEditor } = await import('../../../../packages/modules/catalog/src/admin/pages/ProductEditor');

const SLOT_MODULE = 'acme_pim';
const ZONE_MODULE = 'pim_probe';
const IMG_A = '00000000-0000-4000-8000-0000001936a1';
const IMG_B = '00000000-0000-4000-8000-0000001936a2';
const ATT = '00000000-0000-4000-8000-0000001936b1';
const NEW_ASSET = '00000000-0000-4000-8000-0000001936c1';

/** What each `product.editor.field.after` mount was handed, by `fieldPath`. */
const handed = new Map<string, ProductEditorFieldZoneProps>();

function FieldZoneProbe(props: ProductEditorFieldZoneProps): ReactNode {
  handed.set(props.fieldPath, props);
  return <span data-testid={`zone-${props.fieldPath}`} data-zone="product.editor.field.after" />;
}

function SlotInput(props: FieldSlotProps<string>): ReactNode {
  return <input {...props.control} data-testid="slot-erp-media" value={props.value ?? ''} readOnly={props.readOnly} onChange={(event): void => props.onChange(event.target.value)} />;
}

const SLOT: AdminFieldContribution = {
  fieldSet: 'product',
  forms: [PRODUCT_FORMS.edit.id],
  key: 'erpMedia',
  type: 'string',
  anchor: { field: 'gallery', position: 'after' },
  weight: 0,
  labelKey: 'slot.erpMedia',
  component: () => Promise.resolve({ default: SlotInput }),
};

/** A slot anchored after `name`: where `name` is moved, the layout puts it beside it. */
const SLOT_AFTER_NAME: AdminFieldContribution = { ...SLOT, key: 'erpTitle', anchor: { field: 'name', position: 'after' }, labelKey: 'slot.erpTitle' };

const CONTRIBUTIONS: AdminContributions = {
  zones: [zoneComponent('product.editor.field.after', () => Promise.resolve({ default: FieldZoneProbe as never }))],
};
const REGISTRY = (withSlot: boolean | AdminFieldContribution) => [
  { moduleId: ZONE_MODULE, contributions: CONTRIBUTIONS },
  ...(withSlot ? [{ moduleId: SLOT_MODULE, contributions: { fields: [withSlot === true ? SLOT : withSlot] } as AdminContributions }] : []),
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

let images: string[] = [];

function item(id: string, position: number) {
  return {
    id,
    assetId: id,
    url: `https://cdn.example.com/${id === IMG_A ? 'front' : 'side'}.jpg`,
    position,
    altText: scopedField<string>(id === IMG_A ? 'Front' : 'Side'),
    hidden: scopedField(false),
    assetAltText: null,
  };
}

function read(scope: ScopeRef): ScopedValuesResponse {
  return scopedValuesResponse({
    scope,
    version: '3',
    validScopes: VALID_SCOPES,
    gallery: {
      items: images.map((id, i) => item(id, i)),
      roles: { baseImage: scopedField<string>(IMG_A), smallImage: scopedField<string>(null), thumbnail: scopedField<string>(null) },
    },
    attachments: [
      {
        id: ATT,
        assetId: ATT,
        typeId: ATT,
        position: 0,
        fileName: 'manual.pdf',
        name: scopedField('Manual'),
        description: scopedField<string>(null),
        hidden: scopedField(false),
      },
    ],
  });
}

const SCOPES: ReadonlyArray<[string, string, ScopeRef]> = [
  ['Global', 'scope=global', { level: 'global' }],
  ['Channel', `scope=channel&channel=${CH_RETAIL}`, { level: 'channel', channelId: CH_RETAIL }],
  ['Channel × language', `scope=cl&channel=${CH_RETAIL}&language=pl-PL`, { level: 'channel_language', channelId: CH_RETAIL, languageCode: 'pl-PL' }],
];

const OPERATOR = (text: string) => ({ source: 'operator' as const, text: { en: text } });
const GALLERY = en['productEditor.gallery.title']!;
const ATTACHMENTS = en['productEditor.attachments.title']!;
const MEDIA_TAB = en['productEditor.tab.media']!;
const DETAILS_TAB = en['productEditor.tab.details']!;
const NAME = en['productEditor.field.name']!;
const CATEGORIES = en['productEditor.section.categories']!;
const CONTENT = en['productEditor.section.content']!;
/** The notice's line for a field kept on its tab, naming the section the layout placed it in. */
const keptNotice = (label: string, section: string): string =>
  en['productEditor.formLayout.keptOnTab']!.replace('{field}', label).replace('{section}', section);
/** The notice's line for a slot laid out off Details, naming the section the layout placed it in. */
const slotNotice = (label: string, section: string): string =>
  en['productEditor.formLayout.slotOnDetails']!.replace('{field}', label).replace('{section}', section);
const NOTICE = 'product-form-layout-notice';

/** The one notice of the tab: static (it is there when the tab loads), so no `alert` role and no live role. */
function theNotice(): HTMLElement {
  const notices = screen.getAllByTestId(NOTICE);
  expect(notices).toHaveLength(1);
  const notice = notices[0]!;
  expect(notice).not.toHaveAttribute('role');
  return notice;
}

/** The label the kit renders for a slot field's input. */
const slotLabelOf = (input: HTMLElement): string => document.querySelector(`label[for="${input.id}"]`)!.textContent!.trim();

/** A heading whose text starts with `title` (the immediate or global-only badge follows it). */
const headingNamed = (title: string): RegExp => new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

async function open(tab: 'media' | 'details', query: string, forms: EffectiveFormsResponse, withSlot: boolean | AdminFieldContribution = false): Promise<void> {
  handed.clear();
  images = [IMG_A, IMG_B];
  setUpEditorApi({ read });
  function Editor(): ReactNode {
    return (
      <EffectiveFormsProvider initial={forms}>
        <ProductEditor />
      </EffectiveFormsProvider>
    );
  }
  renderEditor(Editor, {
    url: `/catalog/products/${PRODUCT_ID}?${query}&tab=${tab}`,
    contributions: REGISTRY(withSlot),
    present: [ZONE_MODULE, ...(withSlot ? [SLOT_MODULE] : [])],
  });
  await screen.findByRole('tab', { name: DETAILS_TAB });
  if (tab === 'media') await screen.findByRole('heading', { name: headingNamed(ATTACHMENTS) });
  else await screen.findByRole('region', { name: en['productEditor.section.content']! });
}

/** The section element a heading titles. */
const sectionOf = (heading: HTMLElement): HTMLElement => heading.closest('section')!;

const before = (a: Node, b: Node): boolean => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

afterEach(() => cleanup());

describe('the Media section renders the declared form product.edit, at every scope (193 T062)', () => {
  for (const [label, query] of SCOPES) {
    describe(`at ${label}`, () => {
      it('a label override on gallery replaces only its heading text; Attachments is untouched', async () => {
        await open('media', query, editForm({ gallery: { label: OPERATOR('Product photos') } }));
        const heading = await screen.findByRole('heading', { name: headingNamed('Product photos') });
        expect(screen.queryByRole('heading', { name: headingNamed(GALLERY) })).toBeNull();
        // The images are the gallery's own as before, under the new heading.
        expect(within(sectionOf(heading)).getByRole('textbox', { name: /^Alt text of Image 1/ })).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: headingNamed(ATTACHMENTS) })).toBeInTheDocument();
      });

      it('a help override is the gallery section’s description line, under its heading', async () => {
        await open('media', query, editForm({ gallery: { help: OPERATOR('Photos come from the studio.') } }));
        const heading = await screen.findByRole('heading', { name: headingNamed(GALLERY) });
        const region = sectionOf(heading);
        const line = within(region).getByText('Photos come from the studio.');
        expect(before(heading, line)).toBe(true);
        expect(region).toHaveAccessibleDescription('Photos come from the studio.');
        const attachments = sectionOf(screen.getByRole('heading', { name: headingNamed(ATTACHMENTS) }));
        expect(within(attachments).queryByText('Photos come from the studio.')).toBeNull();
      });

      it('hiding gallery removes its section and its mount; Attachments and its mount stay', async () => {
        await open('media', query, editForm({ gallery: { hidden: true } }));
        await screen.findByRole('heading', { name: headingNamed(ATTACHMENTS) });
        await waitFor(() => expect(screen.getByTestId('zone-attachments')).toBeInTheDocument());
        expect(screen.queryByRole('heading', { name: headingNamed(GALLERY) })).toBeNull();
        expect(screen.queryByTestId('zone-gallery')).toBeNull();
        expect(screen.queryByRole('textbox', { name: /^Alt text of Image/ })).toBeNull();
      });

      it('with both keys hidden there is no Media tab, and ?tab=media opens Details', async () => {
        handed.clear();
        images = [IMG_A, IMG_B];
        setUpEditorApi({ read });
        const forms = editForm({ gallery: { hidden: true }, attachments: { hidden: true } });
        function Editor(): ReactNode {
          return (
            <EffectiveFormsProvider initial={forms}>
              <ProductEditor />
            </EffectiveFormsProvider>
          );
        }
        renderEditor(Editor, { url: `/catalog/products/${PRODUCT_ID}?${query}&tab=media`, contributions: REGISTRY(false), present: [ZONE_MODULE] });
        expect(await screen.findByRole('region', { name: en['productEditor.section.content']! })).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: DETAILS_TAB })).toHaveAttribute('aria-selected', 'true');
        expect(screen.queryByRole('tab', { name: MEDIA_TAB })).toBeNull();
        expect(screen.queryByRole('heading', { name: headingNamed(GALLERY) })).toBeNull();
      });

      it('attachments before gallery swaps the two sections, each keeping its mount before it', async () => {
        await open('media', query, editForm({ attachments: { order: -1 } }));
        const gallery = await screen.findByRole('heading', { name: headingNamed(GALLERY) });
        const attachments = screen.getByRole('heading', { name: headingNamed(ATTACHMENTS) });
        await waitFor(() => expect(screen.getByTestId('zone-gallery')).toBeInTheDocument());
        const galleryZone = screen.getByTestId('zone-gallery');
        const attachmentsZone = screen.getByTestId('zone-attachments');
        expect(before(attachmentsZone, attachments)).toBe(true);
        expect(before(attachments, galleryZone)).toBe(true);
        expect(before(galleryZone, gallery)).toBe(true);
        for (const fieldPath of ['gallery', 'attachments']) {
          const props = handed.get(fieldPath)!;
          expect(Object.keys(props).sort(), fieldPath).toEqual(['fieldPath', 'languageCodes', 'productId', 'saveSession', 'scope']);
          expect(props, fieldPath).toMatchObject({ productId: PRODUCT_ID, fieldPath, languageCodes: null });
        }
      });

      it('name moved onto Media stays in Content at its declared place, with a notice (the field no longer vanishes)', async () => {
        await open('details', query, editForm({ name: { section: 'media', order: -1 } }));
        const content = screen.getByRole('region', { name: en['productEditor.section.content']! });
        const name = await within(content).findByRole('textbox', { name: new RegExp(`^${NAME}`) });
        expect(name).toHaveAttribute('id', 'pf-name');
        const urlKey = within(content).getByRole('textbox', { name: new RegExp(`^${en['productEditor.field.urlKey']!}`) });
        expect(before(name, urlKey)).toBe(true);
        expect(within(theNotice()).getByText(keptNotice(NAME, MEDIA_TAB))).toBeInTheDocument();
        fireEvent.click(screen.getByRole('tab', { name: MEDIA_TAB }));
        await screen.findByRole('heading', { name: headingNamed(GALLERY) });
        // The product's name field, not an attachment's own name.
        expect(document.getElementById('pf-name')).toBeNull();
      });

      it('gallery moved after name stays on Media, with a notice', async () => {
        const forms = editForm({ gallery: { section: 'content', order: 3 } });
        await open('media', query, forms);
        const gallery = await screen.findByRole('heading', { name: headingNamed(GALLERY) });
        const attachments = screen.getByRole('heading', { name: headingNamed(ATTACHMENTS) });
        expect(before(gallery, attachments)).toBe(true);
        expect(within(theNotice()).getByText(keptNotice(GALLERY, CONTENT))).toBeInTheDocument();
        fireEvent.click(screen.getByRole('tab', { name: DETAILS_TAB }));
        await screen.findByRole('region', { name: en['productEditor.section.content']! });
        expect(screen.queryByRole('heading', { name: headingNamed(GALLERY) })).toBeNull();
      });

      it('a slot placed after gallery renders after the last Details field, with a notice', async () => {
        await open('details', query, editForm(), true);
        const slot = await screen.findByTestId('slot-erp-media');
        const categories = screen.getByRole('region', { name: CATEGORIES });
        expect(categories.contains(slot)).toBe(true);
        const lastField = categories.querySelector('[data-field="product:categoryIds"]')!;
        expect(before(lastField, slot)).toBe(true);
        expect(within(theNotice()).getByText(slotNotice(slotLabelOf(slot), MEDIA_TAB))).toBeInTheDocument();
        fireEvent.click(screen.getByRole('tab', { name: MEDIA_TAB }));
        await screen.findByRole('heading', { name: headingNamed(GALLERY) });
        expect(screen.queryByTestId('slot-erp-media')).toBeNull();
        expect(screen.queryByTestId(NOTICE)).toBeNull();
      });

      it('a slot anchored on a field moved to another tab renders after the last Details field; one notice names both', async () => {
        await open('details', query, editForm({ name: { section: 'media', order: -1 } }), SLOT_AFTER_NAME);
        const slot = await screen.findByTestId('slot-erp-media');
        const categories = screen.getByRole('region', { name: CATEGORIES });
        expect(categories.contains(slot)).toBe(true);
        expect(before(categories.querySelector('[data-field="product:categoryIds"]')!, slot)).toBe(true);
        // `name` is back in Content, and the slot did not follow it there.
        const content = screen.getByRole('region', { name: CONTENT });
        expect(content.contains(slot)).toBe(false);
        const notice = theNotice();
        expect(within(notice).getByText(keptNotice(NAME, MEDIA_TAB))).toBeInTheDocument();
        expect(within(notice).getByText(slotNotice(slotLabelOf(slot), MEDIA_TAB))).toBeInTheDocument();
      });
    });
  }
});

describe('the immediate actions under a label override (193 T062)', () => {
  it('adding, removing and reordering images still apply at once', async () => {
    await open('media', 'scope=global', editForm({ gallery: { label: OPERATOR('Product photos') } }));
    const heading = await screen.findByRole('heading', { name: headingNamed('Product photos') });
    expect(heading).toHaveTextContent(IMMEDIATE_BADGE);
    const region = sectionOf(heading);
    api.put.mockResolvedValue({ data: null });
    api.post.mockResolvedValue({ data: null });
    api.delete.mockResolvedValue(undefined);

    fireEvent.click(within(region).getByRole('button', { name: /Move Image 1 down|Image 1.*down/i }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith(`${BASE}/gallery/order`, { orderedGalleryItemIds: [IMG_B, IMG_A] }));

    fireEvent.click(within(region).getByRole('button', { name: en['productEditor.gallery.action.pickOrUpload']! }));
    fireEvent.click(await screen.findByRole('button', { name: 'pick stub' }));
    const add = within(region).getByRole('button', { name: en['productEditor.gallery.action.add']! });
    await waitFor(() => expect(add).toBeEnabled());
    fireEvent.click(add);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`${BASE}/gallery`, { assetId: NEW_ASSET, labels: [] }));

    // Each action holds the others until the gallery is read again.
    const remove = within(region).getByRole('button', { name: /Remove Image 2/ });
    await waitFor(() => expect(remove).toBeEnabled());
    fireEvent.click(remove);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en['productEditor.gallery.removeConfirm']! }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith(`${BASE}/gallery/${IMG_B}`));
    // None of them staged anything for the one Save.
    expect(api.put).not.toHaveBeenCalledWith(`${BASE}/scoped-values`, expect.anything());
  });
});

describe('with no override and the slot module off (P-1, P-6)', () => {
  it('the Media tab is as before: both sections in declared order, each after its mount, no notice, no slot', async () => {
    handed.clear();
    images = [IMG_A, IMG_B];
    setUpEditorApi({ read });
    const forms = editForm();
    function Editor(): ReactNode {
      return (
        <EffectiveFormsProvider initial={forms}>
          <ProductEditor />
        </EffectiveFormsProvider>
      );
    }
    const view = renderEditor(Editor, {
      url: `/catalog/products/${PRODUCT_ID}?scope=global&tab=media`,
      contributions: REGISTRY(true),
      present: [ZONE_MODULE],
      absent: [SLOT_MODULE],
    });
    const gallery = await screen.findByRole('heading', { name: headingNamed(GALLERY) });
    const attachments = screen.getByRole('heading', { name: headingNamed(ATTACHMENTS) });
    await waitFor(() => expect(screen.getByTestId('zone-attachments')).toBeInTheDocument());
    expect(before(screen.getByTestId('zone-gallery'), gallery)).toBe(true);
    expect(before(gallery, screen.getByTestId('zone-attachments'))).toBe(true);
    expect(before(screen.getByTestId('zone-attachments'), attachments)).toBe(true);
    expect(document.querySelectorAll('[data-zone="product.editor.field.after"]')).toHaveLength(2);
    expect(screen.queryByTestId('slot-erp-media')).toBeNull();
    expect(screen.queryByTestId(NOTICE)).toBeNull();
    expect(currentSearch(view).get('tab')).toBe('media');
  });
});
