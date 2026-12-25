import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { adminSession, modulePresence, renderWithSession } from '../../helpers/render-with-session';

/**
 * `specs/218-filter-landing-pages/` T083 (US7) — the filter landing pages file in the import/export
 * centre: checked first, applied second, with the owner's sentences. The steps themselves are
 * covered by the URL redirects import, which shares the component; here is what differs: the
 * entity's address, its counts and sentences, no options and nothing to undo.
 */

const report = {
  imported: 1,
  errors: [],
  dryRun: true,
  summary: { created: 1, updated: 0, unchanged: 3, deleted: 0, skipped: 0, refused: 1 },
  rows: [
    { rowNumber: 2, outcome: 'created', warnings: ['no_matching_products'], warningMessages: [{ code: 'no_matching_products', message: 'Żaden produkt nie pasuje.' }] },
    { rowNumber: 4, outcome: 'refused', code: 'slug_taken', details: { holderCode: 'a' }, message: 'Klucz URL jest zajęty.' },
  ],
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
    data: { entities: [{ name: 'filter-landing-pages', exportHeader: ['channel'], importHeader: ['channel'], canExport: true, canImport }] },
  });
  renderWithSession(
    <MemoryRouter>
      <ImportExportPage />
    </MemoryRouter>,
    {
      session: adminSession({ permissions: ['filter_landing_pages:read', 'filter_landing_pages:write'] }),
      bundle: keyBundle(),
      // The screen reads module presence since spec 216 (the products export's SEO column choice).
      presence: modulePresence({ present: ['import_export', 'filter_landing_pages'] }),
    },
  );
  const root = (await screen.findByText('entity.filter-landing-pages')).closest('[data-entity]');
  if (!(root instanceof HTMLElement)) throw new Error('no filter-landing-pages card');
  return within(root);
}

beforeEach(() => {
  api.post.mockResolvedValue({ data: report });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('Filter landing pages import in the import centre (218 T083)', () => {
  it('checks the file, shows its counts and the owner’s sentences, then applies the same file', async () => {
    const c = await card();
    expect(c.getByText('filterLandingPages.hint')).toBeInTheDocument();
    expect(c.queryByLabelText('urlRedirects.flattenChains')).toBeNull();
    const file = new File(['channel\nweb\n'], 'pages.csv', { type: 'text/csv' });
    Object.defineProperty(file, 'text', { value: async () => 'channel\nweb\n' });
    fireEvent.change(c.getByLabelText('urlRedirects.checkFile'), { target: { files: [file] } });

    expect(await c.findByTestId('filter-landing-pages-count-unchanged')).toHaveTextContent('3');
    expect(c.queryByTestId('filter-landing-pages-count-deleted')).toBeNull();
    expect(c.getByText('filterLandingPages.review.scope')).toBeInTheDocument();
    expect(c.getByText('Żaden produkt nie pasuje.')).toBeInTheDocument();
    expect(c.getByText('Klucz URL jest zajęty.')).toBeInTheDocument();
    expect(c.getByText('slug_taken')).toBeInTheDocument();

    fireEvent.click(c.getByRole('button', { name: 'urlRedirects.apply' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
    expect(api.post.mock.calls.map(([url]) => url)).toEqual([
      '/api/v1/admin/import/filter-landing-pages?dryRun=true&fileName=pages.csv',
      '/api/v1/admin/import/filter-landing-pages?fileName=pages.csv',
    ]);
    expect(await c.findByText('filterLandingPages.applied')).toBeInTheDocument();
    expect(c.queryByRole('link', { name: 'urlRedirects.openImports' })).toBeNull();
  });

  it('offers only the export without the write permission', async () => {
    const c = await card(false);
    expect(c.queryByLabelText('urlRedirects.checkFile')).toBeNull();
    expect(c.getByText('exportCsv')).toBeInTheDocument();
  });
});
