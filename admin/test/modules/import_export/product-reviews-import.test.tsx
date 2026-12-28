import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { adminSession, modulePresence, renderWithSession } from '../../helpers/render-with-session';

/**
 * `specs/215-product-reviews/` T089 (US4) — the product reviews file in the import/export centre. The
 * steps are the URL redirects import's, which shares the component; here is what differs: the entity's
 * address, its counts and its sentences.
 */

const report = {
  imported: 7,
  errors: [],
  dryRun: true,
  summary: { created: 7, updated: 0, unchanged: 3, deleted: 0, skipped: 0, refused: 1 },
  rows: [{ rowNumber: 4, outcome: 'refused', code: 'unknown_sku', message: 'Żaden produkt nie ma SKU „X”.' }],
};

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { ...actual.apiClient, ...api } };
});

const { default: ImportExportPage } = await import('../../../../packages/modules/import_export/src/admin/pages/ImportExportPage');

function keyBundle(): Bundle {
  const en = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/modules/import_export/i18n/en.json'), 'utf8')) as Record<string, string>;
  return { import_export: Object.fromEntries(Object.keys(en).map((key) => [key, key])) };
}

async function card(canImport = true): Promise<ReturnType<typeof within>> {
  api.get.mockResolvedValue({
    data: { entities: [{ name: 'product-reviews', exportHeader: ['sku'], importHeader: ['sku'], canExport: true, canImport }] },
  });
  renderWithSession(
    <MemoryRouter>
      <ImportExportPage />
    </MemoryRouter>,
    {
      session: adminSession({ permissions: ['product_reviews:read', 'product_reviews:import'] }),
      bundle: keyBundle(),
      // The screen reads module presence since spec 216 (the products export's SEO column choice).
      presence: modulePresence({ present: ['import_export', 'product_reviews'] }),
    },
  );
  const root = (await screen.findByText('entity.product-reviews')).closest('[data-entity]');
  if (!(root instanceof HTMLElement)) throw new Error('no product-reviews card');
  return within(root);
}

beforeEach(() => {
  api.post.mockResolvedValue({ data: report });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('Product reviews import in the import centre (215 T089)', () => {
  it('checks the file, shows its counts and the owner’s sentence, then applies the same file', async () => {
    const c = await card();
    expect(c.getByText('productReviews.hint')).toBeInTheDocument();
    expect(c.queryByText('importCsv')).toBeNull();
    const file = new File(['sku\nX\n'], 'reviews.csv', { type: 'text/csv' });
    fireEvent.change(c.getByLabelText('urlRedirects.checkFile'), { target: { files: [file] } });

    expect(await c.findByTestId('product-reviews-count-unchanged')).toHaveTextContent('3');
    expect(c.queryByTestId('product-reviews-count-updated')).toBeNull();
    expect(c.getByText('productReviews.review.scope')).toBeInTheDocument();
    expect(c.getByText('Żaden produkt nie ma SKU „X”.')).toBeInTheDocument();

    fireEvent.click(c.getByRole('button', { name: 'urlRedirects.apply' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
    expect(api.post.mock.calls.map(([url]) => url)).toEqual([
      '/api/v1/admin/import/product-reviews?dryRun=true&fileName=reviews.csv',
      '/api/v1/admin/import/product-reviews?fileName=reviews.csv',
    ]);
    // Spec 216 (FR-027) — both requests carry the file itself, as its bytes, for the server's strict UTF-8 decoder.
    for (const [, body, config] of api.post.mock.calls) {
      expect(body).toBe(file);
      expect(config).toMatchObject({ headers: { 'Content-Type': 'text/csv' } });
    }
    expect(await c.findByText('productReviews.applied')).toBeInTheDocument();
  });

  it('offers only the export without the import permission', async () => {
    const c = await card(false);
    expect(c.queryByLabelText('urlRedirects.checkFile')).toBeNull();
    expect(c.getByText('exportCsv')).toBeInTheDocument();
  });
});
