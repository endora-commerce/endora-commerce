import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/**
 * Spec 202 (FR-059) — a queued bulk edit's per-product reason is said in words, in the admin's
 * language, as the bulk edit dialog says it: never the raw reason value or the error code. A
 * product refused on a governed sales channel tells the operator to use the product editor.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: { get: (...a: unknown[]) => getSpy(...a), post: (...a: unknown[]) => postSpy(...a), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const { BulkOperationDetailPage } = await import(
  '../../../../packages/modules/catalog/src/admin/pages/BulkOperationDetailPage'
);

const here = dirname(fileURLToPath(import.meta.url));
const catalogBundle = (language: 'en' | 'pl'): Record<string, string> =>
  JSON.parse(
    readFileSync(resolve(here, `../../../../packages/modules/catalog/i18n/${language}.json`), 'utf8'),
  ) as Record<string, string>;

const OP_ID = '00000000-0000-4000-8000-00000000b593';
const REFUSED = '00000000-0000-4000-8000-0000000000a1';

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  getSpy.mockResolvedValue({
    data: {
      id: OP_ID,
      type: 'product_bulk_update',
      status: 'completed',
      total: 1,
      processed: 1,
      succeeded: 0,
      skipped: 0,
      failed: 1,
      requestedByAdminUserId: '00000000-0000-4000-8000-0000000000ad',
      touchedFields: ['status'],
      results: [
        {
          productId: REFUSED,
          status: 'failed',
          reason: 'governed_reactivation',
          details: { code: 'PRODUCT_REACTIVATION_GOVERNED', message: 'English developer message' },
        },
      ],
      error: null,
      logs: [],
      reversible: true,
      undoStatus: 'none',
      undoneAt: null,
      createdAt: '2026-11-30T10:00:00.000Z',
      startedAt: '2026-11-30T10:00:00.000Z',
      finishedAt: '2026-11-30T10:00:01.000Z',
    },
  });
  postSpy.mockResolvedValue({ data: [{ id: REFUSED, sku: 'SKU-REFUSED', name: 'Refused' }] });
});
afterEach(() => vi.clearAllMocks());

function renderPage(language: 'en' | 'pl'): void {
  renderWithI18n(
    <MemoryRouter initialEntries={[`/catalog/bulk-operations/${OP_ID}`]}>
      <Routes>
        <Route path="/catalog/bulk-operations/:id" element={<BulkOperationDetailPage />} />
      </Routes>
    </MemoryRouter>,
    { catalog: catalogBundle(language) },
    { language },
  );
}

describe('bulk operation detail — the reason of a failed product (spec 202)', () => {
  it.each([
    ['en', /make this change in the product editor/i],
    ['pl', /wprowadź tę zmianę w edytorze produktu/i],
  ] as const)('%s: says the governed refusal in words, never the reason value or the code', async (language, words) => {
    renderPage(language);
    const row = (await screen.findByText('Refused')).closest('tr') as HTMLElement;
    expect(row.textContent).toMatch(words);
    expect(row.textContent).not.toMatch(/governed_reactivation|PRODUCT_REACTIVATION_GOVERNED|English developer message/);
  });
});
