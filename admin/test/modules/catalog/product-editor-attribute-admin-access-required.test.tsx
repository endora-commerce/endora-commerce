import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { CompletenessSummary, ScopeRef } from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import {
  BASE,
  CH_RETAIL,
  PRODUCT_ID,
  VALID_SCOPES,
  api,
  en,
  renderEditor,
  scopedField,
  scopedValuesResponse,
  setUpEditorApi,
} from './product-editor-harness';

/**
 * Issue #1336 — the product editor never points the operator at a field it does not show.
 *
 * A required attribute is editable in the admin (feature 175 SD-2): the definition service refuses
 * a required attribute that is read-only or hidden on every create and update, so the server
 * cannot store the combination. Should a read arrive with it anyway (a row written outside the
 * service), the editor applies SD-2 itself and treats a required attribute as editable, whatever
 * its level: the completeness summary, the scope map, the "required" check before a save and the
 * focus after it then name a field that is on screen and can be filled. A refusal the server
 * answers at a hidden attribute's path is a form-level message, never a field error.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { api: double } = await import('./product-editor-api-double');
  return { ...actual, apiClient: double };
});

const { ProductEditor } = await import('../../../../packages/modules/catalog/src/admin/pages/ProductEditor');

const SET_ID = '55555555-5555-4555-8555-555555555505';
const AT_CL = `/catalog/products/${PRODUCT_ID}?scope=cl&channel=${CH_RETAIL}&language=pl-PL`;
const REASON = en['productEditor.attributes.readOnlyReason']!;

function read(completeness: CompletenessSummary, globalValues: { serial: string | null; batch: string | null }) {
  return (scope: ScopeRef) => {
    const base = scopedValuesResponse({ scope, validScopes: VALID_SCOPES });
    const view = (value: string | null) =>
      scopedField<unknown>(value, {
        source: value === null ? 'absent' : scope.level === 'global' ? 'set' : 'inherited_global',
        ...(value !== null && scope.level === 'global' ? { ownValue: value } : {}),
        levels: ['G', 'C', 'CL'],
        required: true,
      });
    return scopedValuesResponse({
      scope,
      version: '3',
      validScopes: VALID_SCOPES,
      completeness,
      product: { ...base.data.product, attributeSetId: SET_ID },
      attributes: [
        { key: 'serial', label: { 'en-US': 'Serial' }, valueType: 'string', isRequired: true, adminAccess: 'hidden', view: view(globalValues.serial) },
        { key: 'batch', label: { 'en-US': 'Batch' }, valueType: 'string', isRequired: true, adminAccess: 'read', view: view(globalValues.batch) },
        {
          key: 'sync_token',
          label: { 'en-US': 'Sync token' },
          valueType: 'string',
          isRequired: false,
          adminAccess: 'hidden',
          view: scopedField<unknown>('tok', { source: 'set', ownValue: 'tok', levels: ['G'] }),
        },
        {
          key: 'material',
          label: { 'en-US': 'Material' },
          valueType: 'string',
          isRequired: false,
          adminAccess: 'edit',
          view: scopedField<unknown>('steel', { source: 'set', ownValue: 'steel', levels: ['G', 'C', 'CL'] }),
        },
      ],
    });
  };
}

const MISSING_HERE: CompletenessSummary = { level: 'channel_language', missing: ['attribute:serial', 'attribute:batch'] };

afterEach(() => cleanup());

describe('#1336 — a required attribute arriving read-only or hidden is shown and editable (SD-2)', () => {
  it('renders both as inputs with no read-only reason, and leaves a hidden optional one out', async () => {
    setUpEditorApi({ read: read(MISSING_HERE, { serial: null, batch: null }) });
    renderEditor(ProductEditor, { url: `${AT_CL}&tab=attributes` });
    for (const label of ['Serial', 'Batch']) {
      const input = await screen.findByLabelText(label);
      const field = input.closest('[data-field]') as HTMLElement;
      // Inheriting below Global, the value is set by unticking "Use value from …": the choice is there.
      expect(within(field).getByRole('checkbox'), label).toBeInTheDocument();
      expect(input, label).toHaveAttribute('aria-required', 'true');
      expect(field.textContent ?? '', label).not.toContain(REASON);
    }
    expect(screen.queryByLabelText('Sync token')).toBeNull();
  });

  it('the completeness summary names them, and each link opens a field that is on screen', async () => {
    setUpEditorApi({ read: read(MISSING_HERE, { serial: null, batch: null }) });
    renderEditor(ProductEditor, { url: AT_CL });
    const summary = await screen.findByTestId('completeness-summary');
    fireEvent.click(await within(summary).findByRole('link', { name: 'Serial' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Serial')));
    fireEvent.click(within(screen.getByTestId('completeness-summary')).getByRole('link', { name: 'Batch' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Batch')));
  });

  it('the scope map names a missing required attribute that arrived hidden', async () => {
    const overview = {
      data: {
        channels: [{ channelId: CH_RETAIL, name: { 'en-US': 'Retail PL' }, isMember: true, languages: ['pl-PL'] }],
        languages: ['pl-PL'],
        cells: [
          {
            channelId: CH_RETAIL,
            languageCode: 'pl-PL',
            available: false,
            effectiveStatus: 'active',
            statusSource: 'global',
            overriddenFields: [],
            missing: ['attribute:serial'],
          },
        ],
        channelRows: [{ channelId: CH_RETAIL, overriddenFields: [] }],
        orphans: [],
      },
    };
    setUpEditorApi({
      read: read(MISSING_HERE, { serial: null, batch: null }),
      extra: (path) => (path === `${BASE}/scope-overview` ? overview : undefined),
    });
    renderEditor(ProductEditor, { url: `/catalog/products/${PRODUCT_ID}?scope=global&scopeMap=1` });
    const table = await screen.findByRole('table', { name: en['productEditor.scopeOverview.title']! });
    await waitFor(() => expect(table).toHaveTextContent(/serial/));
  });

  it('the required check before a save is said on the field, which is on screen and takes focus', async () => {
    setUpEditorApi({ read: read({ level: 'global', incompleteScopes: 0 }, { serial: 'S-1', batch: 'B-1' }) });
    renderEditor(ProductEditor, { url: `/catalog/products/${PRODUCT_ID}?tab=attributes` });
    const serial = await screen.findByLabelText('Serial');
    fireEvent.change(serial, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(serial).toHaveAttribute('aria-invalid', 'true'));
    await waitFor(() => expect(document.activeElement).toBe(serial));
    expect(api.put.mock.calls.some(([path]) => path === `${BASE}/scoped-values`)).toBe(false);
  });

  it('a refusal at a hidden attribute is a form-level message, never a field error', async () => {
    setUpEditorApi({ read: read({ level: 'global', incompleteScopes: 0 }, { serial: 'S-1', batch: 'B-1' }) });
    api.put.mockRejectedValue(
      new ApiError(422, {
        error: {
          code: 'FIELD_RULE_VIOLATION',
          message: 'A field breaks a rule.',
          details: [{ path: 'attributeValues.sync_token', code: 'too_long', params: { limit: 3 }, message: 'Use at most 3 characters.' }],
        },
      } as never),
    );
    renderEditor(ProductEditor, { url: `/catalog/products/${PRODUCT_ID}?tab=attributes` });
    fireEvent.change(await screen.findByLabelText('Material'), { target: { value: 'oak' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    expect(await screen.findByTestId('product-save-error')).toHaveTextContent('A field breaks a rule.');
    expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0);
  });
});
