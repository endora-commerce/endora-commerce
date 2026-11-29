import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { ProductEditorFieldZoneProps, ScopeRef, ScopedFieldView } from '@endora-commerce/contracts';
import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import {
  BASE,
  CH_RETAIL,
  PRODUCT_ID,
  VALID_SCOPES,
  en,
  renderEditor,
  scopedField,
  scopedValuesResponse,
  setUpEditorApi,
} from './product-editor-harness';

/**
 * `specs/193-admin-form-extensions/` WP-P1, T052 (FR-125, invariant P-1 of
 * `contracts/product-editor-adoption.md` §2) — the product editor's accessible
 * structure **before** it adopts declared form sections, recorded at Global,
 * Channel and Channel × language scope.
 *
 * What is recorded, per tab the adoption touches (Details: identity, content,
 * availability, categories; Media & files: gallery, attachments; Attributes:
 * the `attributeValues.*` family), is every heading (with its level), section
 * landmark, group, form control and button of the tab panel, in document
 * order, with its role, accessible name and the `required` / `readonly` /
 * `disabled` states — and every editor zone mount in its place, with the props
 * it was handed (FR-122). Values are not recorded: the gate is the structure.
 *
 * Recorded against the current editor, so it is green now. **It is held from
 * here on**: WP-P2 to WP-P7 swap the sections to `DeclaredFormSection` one by
 * one, and with no override and no slot each must leave this snapshot exactly
 * as it is (SC-006). Re-recording it is a decision about the editor's
 * structure, never a way to make an adoption pass.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { api: double } = await import('./product-editor-api-double');
  return { ...actual, apiClient: double };
});

const { ProductEditor } = await import('../../../../packages/modules/catalog/src/admin/pages/ProductEditor');
const { fieldDomId } = await import('../../../../packages/modules/catalog/src/admin/components/editor/editor-context');
const { PRODUCT_EDITOR_FIELDS, editorFieldPathOf } = await import('../../../../packages/modules/catalog/src/admin/lib/product-form-fields');
const { PRODUCT_FIELD_SET } = await import('@endora-commerce/contracts');

const IMG = '00000000-0000-4000-8000-0000000001c1';
const ATT = '00000000-0000-4000-8000-0000000001d1';
const ATT_TYPE = '00000000-0000-4000-8000-0000000001d2';
const SET_ID = '00000000-0000-4000-8000-0000000000e1';
const CATEGORY = '00000000-0000-4000-8000-0000000001f1';

/** The zones the three tabs mount. Each probe records where it rendered and what it was handed. */
const PROBED_ZONES = ['product.editor.details.before', 'product.editor.field.after'] as const;

function probeFor(zone: string) {
  return function ZoneProbe(props: Partial<ProductEditorFieldZoneProps> & { productId: string; saveSession?: unknown }): ReactNode {
    const scope = props.scope;
    const where = scope === undefined ? 'none' : scope.level;
    const handed = [
      props.fieldPath === undefined ? null : `fieldPath=${props.fieldPath}`,
      scope === undefined ? null : `scope=${where}`,
      props.languageCodes === undefined ? null : `languageCodes=${props.languageCodes === null ? 'null' : 'set'}`,
      `saveSession=${props.saveSession ? 'yes' : 'no'}`,
    ].filter((part) => part !== null);
    return <span data-zone-probe={zone} data-zone-props={handed.join(' ')} />;
  };
}

const CONTRIBUTIONS: AdminContributions = {
  zones: PROBED_ZONES.map((zone) => zoneComponent(zone, () => Promise.resolve({ default: probeFor(zone) as never }))),
};
const PROBE_MODULE = 'adoption_snapshot';
const REGISTRY = [{ moduleId: PROBE_MODULE, contributions: CONTRIBUTIONS }];

/** A field's view at a scope: its own value at Global, the inherited one below. */
function at<T>(scope: ScopeRef, value: T | null, over: Partial<ScopedFieldView<T>> = {}): ScopedFieldView<T> {
  if (scope.level === 'global') return scopedField<T>(value, over);
  return scopedField<T>(value, {
    source: 'inherited_global',
    inheritedValue: { value, level: 'G' },
    ...over,
  });
}

function attribute(scope: ScopeRef, key: string, valueType: string, value: unknown, levels: Array<'G' | 'C' | 'CL'>, isRequired = false) {
  return {
    key,
    label: { 'en-US': key[0]!.toUpperCase() + key.slice(1) },
    valueType,
    isRequired,
    view: at<unknown>(scope, value, {
      levels,
      supportedHere: scope.level === 'global' || (scope.level === 'channel' ? levels.includes('C') : levels.includes('CL')),
    }),
  };
}

function read(scope: ScopeRef) {
  const base = scopedValuesResponse().data;
  return scopedValuesResponse({
    scope,
    version: '3',
    validScopes: VALID_SCOPES,
    product: { ...base.product, attributeSetId: SET_ID, categoryIds: [CATEGORY] },
    fields: {
      name: at(scope, 'Drill', { required: true }),
      description: at<string>(scope, 'A cordless drill.'),
      status: at<'active' | 'inactive'>(scope, 'active'),
      window: at(scope, { from: null, until: null }, { levels: ['G', 'C'], supportedHere: scope.level !== 'channel_language' }),
      audience: at(scope, { visibility: 'public' as const, allowedOrganizationIds: [] }, {
        levels: ['G', 'C'],
        supportedHere: scope.level !== 'channel_language',
      }),
      urlKey: at(scope, 'drill', { required: true }),
    },
    attributes: [
      attribute(scope, 'material', 'string', 'Steel', ['G', 'C', 'CL'], true),
      attribute(scope, 'weight', 'number', 2.5, ['G', 'C']),
      attribute(scope, 'cordless', 'boolean', true, ['G', 'C']),
      attribute(scope, 'warranty', 'string', '2 years', ['G']),
    ],
    gallery: {
      items: [
        {
          id: IMG,
          assetId: IMG,
          url: 'https://cdn.example.com/front.jpg',
          position: 0,
          altText: at<string>(scope, 'Front'),
          hidden: at(scope, false),
          assetAltText: null,
        },
      ],
      roles: { baseImage: at<string>(scope, IMG), smallImage: at<string>(scope, null), thumbnail: at<string>(scope, null) },
    },
    attachments: [
      {
        id: ATT,
        assetId: ATT,
        typeId: ATT_TYPE,
        position: 0,
        fileName: 'manual.pdf',
        name: at(scope, 'Manual'),
        description: at<string>(scope, null),
        hidden: at(scope, false),
      },
    ],
  });
}

function setUp(): void {
  setUpEditorApi({
    read,
    extra: (path) => {
      if (path === '/api/v1/admin/catalog/categories') {
        return { data: [{ id: CATEGORY, parentCategoryId: null, name: { en: 'Tools' }, slug: 'tools', sortOrder: 0 }] };
      }
      if (path === '/api/v1/admin/catalog/attribute-sets') return { data: [{ id: SET_ID, code: 'default', isSystem: true }] };
      if (path === `${BASE}/url-keys`) return { data: { global: 'drill', channels: [], redirects: [] } };
      return undefined;
    },
  });
}

afterEach(() => cleanup());

const SCOPES = {
  global: 'scope=global',
  channel: `scope=channel&channel=${CH_RETAIL}`,
  locale: `scope=cl&channel=${CH_RETAIL}&language=pl-PL`,
} as const;

/**
 * What each tab must have rendered before it is read, and how many zone mounts it holds at each
 * scope (FR-122). Below Global a field that is global only, or not set at that level, renders
 * read-only without its notes — so without its `product.editor.field.after` mount: Categories
 * on Details; on Attributes the Global-only one, and at Channel × language every attribute but
 * the text one.
 */
const TABS = {
  details: { ready: () => screen.findByRole('heading', { name: en['productEditor.section.categories']! }), zones: { global: 4, channel: 3, locale: 3 } },
  media: { ready: () => screen.findByText('manual.pdf'), zones: { global: 2, channel: 2, locale: 2 } },
  attributes: { ready: () => screen.findByLabelText(/^Material/), zones: { global: 4, channel: 3, locale: 1 } },
} as const;

const ROLES = [
  'heading',
  'region',
  'group',
  'radiogroup',
  'textbox',
  'searchbox',
  'combobox',
  'listbox',
  'checkbox',
  'switch',
  'radio',
  'spinbutton',
  'slider',
  'button',
  'link',
] as const;

function states(element: Element): string {
  const flags: string[] = [];
  const control = element as HTMLInputElement;
  if (control.required === true || element.getAttribute('aria-required') === 'true') flags.push('required');
  if (control.readOnly === true || element.getAttribute('aria-readonly') === 'true') flags.push('readonly');
  if (control.disabled === true || element.getAttribute('aria-disabled') === 'true') flags.push('disabled');
  return flags.length === 0 ? '' : ` [${flags.join(', ')}]`;
}

/** The tab panel's accessible structure, one line per node, in document order. */
function structure(panel: HTMLElement): string[] {
  const lines = new Map<Element, string>();
  for (const role of ROLES) {
    within(panel).queryAllByRole(role, {
      name: (name, element) => {
        const level = role === 'heading' ? `[${element.tagName.slice(1)}]` : '';
        lines.set(element, `${role}${level} "${name.replace(/\s+/g, ' ').trim()}"${states(element)}`);
        return true;
      },
    });
  }
  for (const probe of panel.querySelectorAll('[data-zone-probe]')) {
    lines.set(probe, `zone ${probe.getAttribute('data-zone-probe')} (${probe.getAttribute('data-zone-props')})`);
  }
  return [...lines.entries()]
    .sort(([a], [b]) => (a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
    .map(([, line]) => line);
}

describe('the product editor before adoption: its accessible structure per scope (193 T052, FR-125, P-1)', () => {
  for (const [scopeName, query] of Object.entries(SCOPES)) {
    for (const [tab, { ready, zones }] of Object.entries(TABS)) {
      it(`${tab} at ${scopeName}`, async () => {
        setUp();
        renderEditor(ProductEditor, { url: `/catalog/products/${PRODUCT_ID}?${query}&tab=${tab}`, contributions: REGISTRY, present: [PROBE_MODULE] });
        await ready();
        const panel = screen.getByRole('tabpanel');
        await waitFor(() => expect(within(panel).queryByText(en['productEditor.loading']!)).toBeNull());
        await waitFor(() => expect(panel.querySelectorAll('[data-zone-probe]')).toHaveLength(zones[scopeName as keyof typeof SCOPES]));
        expect(structure(panel)).toMatchSnapshot();
      });
    }
  }
});

/**
 * T055 — the module-local map from a field-set key to the `EditorField` that renders it names
 * fields the editor really renders, at Global, on the tab each lives on — so a section that adopts
 * from WP-P2 on can hand a key's effective field to the right `EditorField`.
 */
describe('the key-to-fieldPath map names fields the editor renders (193 T055)', () => {
  const TAB_OF: Record<string, keyof typeof TABS> = { gallery: 'media', attachments: 'media', 'attributeValues.*': 'attributes' };

  it('maps every key of the field set, and nothing else', () => {
    expect(Object.keys(PRODUCT_EDITOR_FIELDS).sort()).toEqual(PRODUCT_FIELD_SET.fields.map((field) => field.key).sort());
  });

  for (const tab of Object.keys(TABS) as Array<keyof typeof TABS>) {
    it(`${tab}: every key on it resolves to a rendered field`, async () => {
      setUp();
      renderEditor(ProductEditor, { url: `/catalog/products/${PRODUCT_ID}?scope=global&tab=${tab}`, contributions: REGISTRY, present: [PROBE_MODULE] });
      await TABS[tab].ready();
      const panel = screen.getByRole('tabpanel');
      const missing = Object.entries(PRODUCT_EDITOR_FIELDS)
        .filter(([key]) => (TAB_OF[key] ?? 'details') === tab)
        .filter(([, field]) =>
          'fieldPath' in field
            ? panel.querySelector(`#${fieldDomId(field.fieldPath)}`) === null
            : field.fieldPathPrefixes.every((prefix) => panel.querySelector(`[id^="${fieldDomId(prefix)}"]`) === null),
        )
        .map(([key]) => key);
      expect(missing).toEqual([]);
    });
  }

  it('resolves one member of the attribute family to its field (FR-123), and a composite to none', () => {
    expect(editorFieldPathOf('attributeValues.material')).toBe('attribute:material');
    expect(editorFieldPathOf('categories')).toBe('product:categoryIds');
    expect(editorFieldPathOf('gallery')).toBeUndefined();
    expect(editorFieldPathOf('attributeValues.*')).toBeUndefined();
    expect(editorFieldPathOf('sku')).toBeUndefined();
  });
});
