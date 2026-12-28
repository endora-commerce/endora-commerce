import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ScopeRef } from '@endora-commerce/contracts';
import {
  BASE,
  CH_RETAIL,
  PRODUCT_ID,
  VALID_SCOPES,
  api,
  en,
  pl,
  renderEditor,
  scopedField,
  scopedValuesResponse,
  setUpEditorApi,
} from './product-editor-harness';

/**
 * Issue #1336 (feature 175 FR-036, OD-8) — the product editor honours an attribute's admin access
 * level. An `edit` attribute is an input as before. A `read` one shows its value with no input and
 * says in words, tied to the value for a screen reader, why it cannot be edited; a `read` Page
 * Builder card keeps its summary and offers no **Edit content**. A `hidden` one is not on the
 * Attributes tab, among the content cards, or in the scope map. The Save is unchanged: a field the
 * operator did not change is never sent, so the values of `read` and `hidden` attributes survive.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { api: double } = await import('./product-editor-api-double');
  return { ...actual, apiClient: double };
});

const { ProductEditor } = await import('../../../../packages/modules/catalog/src/admin/pages/ProductEditor');

const SET_ID = '55555555-5555-4555-8555-555555555505';
const AT_G = `/catalog/products/${PRODUCT_ID}?tab=attributes`;
const AT_CL = `/catalog/products/${PRODUCT_ID}?scope=cl&channel=${CH_RETAIL}&language=pl-PL&tab=attributes`;
const REASON = en['productEditor.attributes.readOnlyReason']!;

function read(scope: ScopeRef) {
  const base = scopedValuesResponse({ scope, validScopes: VALID_SCOPES });
  return scopedValuesResponse({
    scope,
    version: '7',
    validScopes: VALID_SCOPES,
    product: { ...base.data.product, attributeSetId: SET_ID },
    attributes: [
      {
        key: 'material',
        label: { 'en-US': 'Material' },
        valueType: 'string',
        isRequired: false,
        adminAccess: 'edit',
        view: scopedField<unknown>('steel', { source: 'set', ownValue: 'steel', levels: ['G', 'C', 'CL'] }),
      },
      {
        key: 'erp_code',
        label: { 'en-US': 'ERP code' },
        valueType: 'string',
        isRequired: false,
        adminAccess: 'read',
        view: scopedField<unknown>('ERP-1', { source: 'set', ownValue: 'ERP-1', levels: ['G', 'C', 'CL'] }),
      },
      {
        key: 'warehouse_zone',
        label: { 'en-US': 'Warehouse zone' },
        valueType: 'number',
        isRequired: false,
        adminAccess: 'read',
        // Set at Global or per channel only: at Channel × language it is not editable for a scope reason too.
        view: scopedField<unknown>(4, { source: scope.level === 'global' ? 'set' : 'inherited_global', levels: ['G', 'C'], supportedHere: scope.level !== 'channel_language' }),
      },
      {
        key: 'sync_token',
        label: { 'en-US': 'Sync token' },
        valueType: 'string',
        isRequired: false,
        adminAccess: 'hidden',
        view: scopedField<unknown>('tok-1', { source: 'set', ownValue: 'tok-1', levels: ['G'] }),
      },
    ],
  });
}

const CONTENT_LIST = {
  productId: PRODUCT_ID,
  attributeSetId: SET_ID,
  attributes: [
    {
      attributeId: 'a-guide',
      key: 'buying_guide',
      label: { 'en-US': 'Buying guide' },
      labelDefault: 'Buying guide',
      position: 1,
      adminAccess: 'read',
      languages: [{ language: 'en-US', filled: true, blocks: 3, excerpt: 'Choosing the right drill' }],
    },
    {
      attributeId: 'a-feed',
      key: 'erp_feed',
      label: { 'en-US': 'ERP feed' },
      labelDefault: 'ERP feed',
      position: 2,
      adminAccess: 'hidden',
      languages: [],
    },
    {
      attributeId: 'a-banner',
      key: 'banner',
      label: { 'en-US': 'Banner' },
      labelDefault: 'Banner',
      position: 3,
      adminAccess: 'edit',
      languages: [],
    },
  ],
};

const OVERVIEW = {
  data: {
    channels: [{ channelId: CH_RETAIL, name: { 'en-US': 'Retail PL' }, isMember: true, languages: ['pl-PL'] }],
    languages: ['pl-PL'],
    cells: [
      {
        channelId: CH_RETAIL,
        languageCode: 'pl-PL',
        available: true,
        effectiveStatus: 'active',
        statusSource: 'global',
        overriddenFields: [
          { field: 'attribute:material', level: 'channel_language' },
          { field: 'attribute:erp_code', level: 'channel_language' },
          { field: 'attribute:sync_token', level: 'channel_language' },
        ],
        missing: [],
      },
    ],
    channelRows: [{ channelId: CH_RETAIL, overriddenFields: ['attribute:erp_code', 'attribute:sync_token', 'returnable'] }],
    orphans: [
      { field: 'attribute:sync_token', channelId: CH_RETAIL, languageCode: null, reason: 'attribute_scope_changed' },
      { field: 'attribute:erp_code', channelId: CH_RETAIL, languageCode: null, reason: 'attribute_scope_changed' },
      { field: 'attribute:material', channelId: CH_RETAIL, languageCode: null, reason: 'attribute_scope_changed' },
    ],
  },
};

function EditorStub(): React.ReactNode {
  return <span data-testid="editor" />;
}

const CONTRIBUTIONS = [
  {
    moduleId: 'cms',
    contributions: {
      zones: [
        {
          zone: 'product.content.editor' as const,
          weight: 100,
          requiredPermission: 'cms.read',
          component: async () => ({ default: EditorStub as never }),
        },
      ],
    },
  },
];
const PERMISSIONS = ['catalog:read', 'catalog:write', 'cms.read'];

function extra(path: string): unknown {
  if (path === `${BASE}/content`) return { data: CONTENT_LIST };
  if (path === `${BASE}/scope-overview`) return OVERVIEW;
  if (path.startsWith('/api/v1/admin/sales-channels?')) return { items: [{ code: 'retail', defaultLanguage: 'en-US' }] };
  if (path === '/api/v1/admin/sales-channels/retail') return { code: 'retail', languages: ['en-US', 'pl-PL'] };
  return undefined;
}

const cards = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>('[data-content-attribute]'));
const describedText = (control: HTMLElement): string =>
  (control.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');

beforeEach(() => {
  setUpEditorApi({ read, extra });
  api.put.mockImplementation(async (path: string) => (path.endsWith('/scoped-values') ? { ...read({ level: 'global' }), warnings: [] } : { data: null }));
});
afterEach(() => cleanup());

describe('#1336 — the product editor honours the attribute admin access level', () => {
  it('an editable attribute stays an input', async () => {
    renderEditor(ProductEditor, { url: AT_G, permissions: PERMISSIONS, contributions: CONTRIBUTIONS });
    const material = await screen.findByLabelText('Material');
    expect(material).not.toHaveAttribute('readonly');
    expect(describedText(material)).not.toContain(REASON);
  });

  it('a read-only attribute shows its value with no input and says why, in its description', async () => {
    renderEditor(ProductEditor, { url: AT_G, permissions: PERMISSIONS, contributions: CONTRIBUTIONS });
    const erp = await screen.findByLabelText('ERP code');
    expect(erp).toHaveValue('ERP-1');
    expect(erp).toHaveAttribute('readonly');
    expect(describedText(erp)).toContain(REASON);
    const field = erp.closest('[data-field="attribute:erp_code"]') as HTMLElement;
    expect(within(field).getByText(REASON)).toBeVisible();
  });

  it('below Global a read-only attribute offers no inheritance choice and no copy to other channels', async () => {
    renderEditor(ProductEditor, { url: AT_CL, permissions: PERMISSIONS, contributions: CONTRIBUTIONS });
    const erp = await screen.findByLabelText('ERP code');
    const field = erp.closest('[data-field="attribute:erp_code"]') as HTMLElement;
    expect(within(field).queryByRole('checkbox')).toBeNull();
    expect(within(field).queryByRole('button')).toBeNull();
    expect(describedText(erp)).toContain(REASON);
    // The editable one keeps both.
    const material = (await screen.findByLabelText('Material')).closest('[data-field="attribute:material"]') as HTMLElement;
    expect(within(material).getByRole('checkbox')).toBeInTheDocument();
  });

  it('where the scope does not hold the value, a read-only attribute still says why and offers no jump', async () => {
    renderEditor(ProductEditor, { url: AT_CL, permissions: PERMISSIONS, contributions: CONTRIBUTIONS });
    const zone = await screen.findByLabelText('Warehouse zone');
    const field = zone.closest('[data-field="attribute:warehouse_zone"]') as HTMLElement;
    expect(describedText(zone)).toContain(REASON);
    expect(within(field).queryByRole('button')).toBeNull();
  });

  it('a hidden attribute is not on the Attributes tab', async () => {
    renderEditor(ProductEditor, { url: AT_G, permissions: PERMISSIONS, contributions: CONTRIBUTIONS });
    await screen.findByLabelText('Material');
    expect(screen.queryByLabelText('Sync token')).toBeNull();
    expect(document.querySelector('[data-field="attribute:sync_token"]')).toBeNull();
    expect(screen.queryByDisplayValue('tok-1')).toBeNull();
  });

  it('a read-only content card keeps its summary, says why and offers no Edit content; a hidden one is absent', async () => {
    renderEditor(ProductEditor, { url: AT_G, permissions: PERMISSIONS, contributions: CONTRIBUTIONS });
    await waitFor(() => expect(cards().map((card) => card.getAttribute('data-content-attribute'))).toEqual(['buying_guide', 'banner']));
    const guide = cards()[0]!;
    expect(within(guide).getByText(/Choosing the right drill/)).toBeInTheDocument();
    expect(within(guide).getByText(en['productContent.card.readOnly']!)).toBeInTheDocument();
    expect(within(guide).queryByRole('link')).toBeNull();
    expect(await within(cards()[1]!).findByRole('link', { name: en['productContent.card.edit']! })).toBeInTheDocument();
  });

  it('says why in Polish for a Polish operator', async () => {
    renderEditor(ProductEditor, { url: AT_G, permissions: PERMISSIONS, contributions: CONTRIBUTIONS, language: 'pl' });
    const erp = await screen.findByLabelText('ERP code');
    expect(describedText(erp)).toContain(pl['productEditor.attributes.readOnlyReason']!);
    expect(pl['productEditor.attributes.readOnlyReason']).toBe('Ten atrybut można w panelu administracyjnym tylko odczytać.');
    expect(en['productEditor.attributes.readOnlyReason']).toBe('This attribute can only be read in the admin panel.');
  });

  it('a save sends only the changed field: the read-only and hidden values are never in the request', async () => {
    renderEditor(ProductEditor, { url: AT_G, permissions: PERMISSIONS, contributions: CONTRIBUTIONS });
    fireEvent.change(await screen.findByLabelText('Material'), { target: { value: 'oak' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith(`${BASE}/scoped-values`, expect.anything()));
    const [, body] = api.put.mock.calls.find(([path]) => path === `${BASE}/scoped-values`)!;
    expect(body).toEqual({ scope: {}, version: '7', changes: { attributes: { material: 'oak' } } });
  });

  it('the scope map leaves a hidden attribute out and offers no reset or removal for a read-only one', async () => {
    renderEditor(ProductEditor, { url: `/catalog/products/${PRODUCT_ID}?scope=global&scopeMap=1`, permissions: PERMISSIONS });
    const drawer = await screen.findByRole('dialog', { name: en['productEditor.scope.scopeMap']! });
    await within(drawer).findByRole('table', { name: en['productEditor.scopeOverview.title']! });
    expect(within(drawer).queryByText(/sync_token/)).toBeNull();
    // The read-only attribute is shown — by its key here, the label list being empty — with no action.
    expect(within(drawer).getAllByText(/erp_code/).length).toBeGreaterThan(0);
    expect(within(drawer).queryAllByRole('button', { name: /erp_code/ })).toEqual([]);
    // The editable one keeps its reset and its removal.
    expect(within(drawer).getAllByRole('button', { name: /material/ }).length).toBeGreaterThanOrEqual(2);
  });

  it('the scope map says values that no longer apply exist at hidden attributes, not that there are none', async () => {
    const hiddenOnly = { data: { ...OVERVIEW.data, orphans: OVERVIEW.data.orphans.filter(({ field }) => field === 'attribute:sync_token') } };
    setUpEditorApi({ read, extra: (path) => (path === `${BASE}/scope-overview` ? hiddenOnly : extra(path)) });
    renderEditor(ProductEditor, { url: `/catalog/products/${PRODUCT_ID}?scope=global&scopeMap=1`, permissions: PERMISSIONS });
    const drawer = await screen.findByRole('dialog', { name: en['productEditor.scope.scopeMap']! });
    await within(drawer).findByRole('table', { name: en['productEditor.scopeOverview.title']! });
    const sentence = en['productEditor.scopeOverview.orphans.hidden'];
    expect(sentence).toBeTruthy();
    expect(within(drawer).getByText(sentence!)).toBeTruthy();
    expect(within(drawer).queryByText(en['productEditor.scopeOverview.orphans.none']!)).toBeNull();
    expect(within(drawer).queryByText(/sync_token/)).toBeNull();
  });
});
