import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import type { ScopeRef } from '@endora-commerce/contracts';
import { BASE, PRODUCT_ID, VALID_SCOPES, api, en, pl, renderEditor, scopedValuesResponse, setUpEditorApi } from './product-editor-harness';

/**
 * A URL key outside the key grammar (lower-case Latin letters, digits and hyphens) is refused on
 * the key's field, in the operator's language, saying what is allowed: by the editor before the
 * request, with the contract's own schema, and — should the server refuse it anyway — by mapping
 * the `400 VALIDATION_FAILED` issue at `changes.urlKey` onto the field. The generic English
 * "Request failed validation." never stands alone for it.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { api: double } = await import('./product-editor-api-double');
  return { ...actual, apiClient: double };
});

const { ProductEditor } = await import('../../../../packages/modules/catalog/src/admin/pages/ProductEditor');

const URL_G = `/catalog/products/${PRODUCT_ID}?scope=global`;
const read = (scope: ScopeRef) => scopedValuesResponse({ scope, version: '4', validScopes: VALID_SCOPES });
const GENERIC = 'Request failed validation.';

const scopedPuts = () => api.put.mock.calls.filter(([path]) => String(path).endsWith('/scoped-values'));

async function typeKeyAndSave(bundle: Record<string, string>, key: string): Promise<HTMLElement> {
  const field = await screen.findByLabelText(bundle['productEditor.field.urlKey']!);
  fireEvent.change(field, { target: { value: key } });
  fireEvent.click(screen.getByTestId('product-save'));
  return field;
}

beforeEach(() => setUpEditorApi({ read }));
afterEach(() => cleanup());

describe('a URL key outside the key grammar is refused on its field', () => {
  it.each([
    ['pl', pl],
    ['en', en],
  ] as const)('says the rule on the key field in the operator’s language (%s), and sends nothing', async (language, bundle) => {
    renderEditor(ProductEditor, { url: URL_G, language });
    const field = await typeKeyAndSave(bundle, 'śruba-płaska-0161');
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(field).toHaveAccessibleDescription(expect.stringContaining(bundle['productEditor.save.error.urlKeyInvalid']!));
    expect(scopedPuts()).toHaveLength(0);
    expect(screen.queryByText(GENERIC)).toBeNull();
    // The change is kept for the operator to correct.
    expect(field).toHaveValue('śruba-płaska-0161');
  });

  it.each([
    ['pl', pl],
    ['en', en],
  ] as const)('maps a server 400 at changes.urlKey onto the key field (%s)', async (language, bundle) => {
    api.put.mockImplementation(async (path: string) => {
      if (path.endsWith('/scoped-values')) {
        throw new ApiError(400, {
          error: { code: 'VALIDATION_FAILED', message: GENERIC, details: [{ path: 'changes.urlKey', issue: 'must be kebab-case' }] },
        });
      }
      return { data: null };
    });
    renderEditor(ProductEditor, { url: URL_G, language });
    // A key the client accepts; the server refuses it here only to exercise the mapping.
    const field = await typeKeyAndSave(bundle, 'sruba-plaska-0161');
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(field).toHaveAccessibleDescription(expect.stringContaining(bundle['productEditor.save.error.urlKeyInvalid']!));
    expect(screen.queryByText(GENERIC)).toBeNull();
    expect(screen.queryByText('must be kebab-case')).toBeNull();
  });

  it('a valid key saves as before', async () => {
    api.put.mockImplementation(async () => ({ data: read({ level: 'global' }).data }));
    renderEditor(ProductEditor, { url: URL_G, language: 'pl' });
    const field = await typeKeyAndSave(pl, 'sruba-plaska-0161');
    await waitFor(() => expect(scopedPuts()).toHaveLength(1));
    expect(api.put).toHaveBeenCalledWith(
      `${BASE}/scoped-values`,
      expect.objectContaining({ changes: expect.objectContaining({ urlKey: 'sruba-plaska-0161' }) }),
    );
    expect(field).not.toHaveAttribute('aria-invalid', 'true');
  });
});
