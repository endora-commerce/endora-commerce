import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { adminSession, renderWithSession } from '../../helpers/render-with-session';

/**
 * `specs/213-url-redirects/` T081 (US2; `contracts/csv-format.md`) — the URL redirects file in the
 * import/export centre. The import checks the file first (a dry run) and shows what would happen
 * to it — the counts, and every refused, skipped, warned, updated or deleted row by its row number,
 * its code labelled in `url_redirects`' words — before "Apply" posts the same file for real. A
 * refused row does not stop the run, so the report is never "rolled back". Flattening chains is
 * the operator's choice, sent with both requests. An applied import points to the Imports screen,
 * where it is undone.
 *
 * `import_export`'s keys resolve to themselves; `url_redirects`' bundle is not loaded, so its
 * keys render as their `url_redirects.<key>` placeholders.
 */

const UR = (key: string): string => `url_redirects.${key}`;

const entities = [
  {
    name: 'url-redirects',
    exportHeader: ['action', 'channel', 'source'],
    importHeader: ['source'],
    canExport: true,
    canImport: true,
  },
];

const dryRunReport = {
  imported: 3,
  errors: [],
  dryRun: true,
  summary: { created: 2, updated: 1, unchanged: 4, deleted: 0, skipped: 1, refused: 4 },
  rows: [
    {
      rowNumber: 2,
      outcome: 'refused',
      code: 'URL_REDIRECT_LOOP',
      details: { sources: [{ source: '/loop/a', languageCode: null }, { source: '/loop/b', languageCode: null }], sourceList: '/loop/a, /loop/b' },
      message: 'This change would send visitors in a loop.',
    },
    { rowNumber: 3, outcome: 'refused', code: 'DUPLICATE_IN_FILE', details: { line: 1 }, message: 'Another row of the file has the same old address.' },
    { rowNumber: 4, outcome: 'refused', code: 'VALIDATION_FAILED', details: { column: 'match' }, message: 'The value in the "match" column is not one this file format accepts.' },
    { rowNumber: 5, outcome: 'created', warnings: ['URL_REDIRECT_SHADOWS_LIVE_PAGE'] },
    { rowNumber: 6, outcome: 'updated' },
    { rowNumber: 7, outcome: 'skipped_read_only' },
    { rowNumber: 8, outcome: 'refused', code: 'URL_REDIRECT_CHAIN', details: { code: 'keep_remainder' }, message: 'Chain.' },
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
  const entries: Record<string, string> = {};
  for (const key of Object.keys(en)) entries[key] = key;
  return { import_export: entries };
}

function renderPage(permissions: string[] = ['url_redirects:read', 'url_redirects:write']): void {
  renderWithSession(
    <MemoryRouter>
      <ImportExportPage />
    </MemoryRouter>,
    { session: adminSession({ permissions }), bundle: keyBundle() },
  );
}

async function card(): Promise<ReturnType<typeof within>> {
  const title = await screen.findByText('entity.url-redirects');
  const root = title.closest('[data-entity]');
  if (!(root instanceof HTMLElement)) throw new Error('no url-redirects card');
  return within(root);
}

function csvFile(): File {
  const file = new File(['source,target_type,target\n/a,path,/b\n'], 'redirects.csv', { type: 'text/csv' });
  Object.defineProperty(file, 'text', { value: async () => 'source,target_type,target\n/a,path,/b\n' });
  return file;
}

beforeEach(() => {
  api.get.mockImplementation(async (url: string) => {
    if (url === '/api/v1/admin/import-export/entities') return { data: { entities } };
    throw new Error(`unexpected GET ${url}`);
  });
  api.post.mockImplementation(async (url: string) => {
    if (url.includes('dryRun=true')) return { data: dryRunReport };
    if (url.startsWith('/api/v1/admin/import/url-redirects')) {
      return {
        data: {
          ...dryRunReport,
          dryRun: undefined,
          importId: '00000000-0000-4000-8000-0000000081a1',
        },
      };
    }
    throw new Error(`unexpected POST ${url}`);
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('URL redirects import in the import centre (213 T081)', () => {
  it('checks the file first, with its name and the flattening choice, and offers no one-step import', async () => {
    renderPage();
    const c = await card();
    expect(c.queryByText('importCsv')).toBeNull();
    fireEvent.click(c.getByLabelText('urlRedirects.flattenChains'));
    fireEvent.change(c.getByLabelText('urlRedirects.checkFile'), { target: { files: [csvFile()] } });
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0]?.[0]).toBe('/api/v1/admin/import/url-redirects?dryRun=true&flattenChains=true&fileName=redirects.csv');
  });

  it('shows the counts and each listed row by its row number, labelled in url_redirects\' words', async () => {
    renderPage();
    const c = await card();
    fireEvent.change(c.getByLabelText('urlRedirects.checkFile'), { target: { files: [csvFile()] } });
    expect(await c.findByTestId('url-redirects-count-created')).toHaveTextContent('2');
    expect(c.getByTestId('url-redirects-count-refused')).toHaveTextContent('4');
    expect(c.getByTestId('url-redirects-count-skipped')).toHaveTextContent('1');

    const table = c.getByRole('table', { name: 'urlRedirects.rows' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell')[0]?.textContent)).toEqual(['2', '3', '4', '5', '6', '7', '8']);
    expect(within(rows[0]!).getByText('urlRedirects.outcome.refused')).toBeInTheDocument();
    expect(within(rows[0]!).getByText(UR('errors.URL_REDIRECT_LOOP'))).toBeInTheDocument();
    expect(within(rows[1]!).getByText(UR('import.refusal.DUPLICATE_IN_FILE'))).toBeInTheDocument();
    expect(within(rows[2]!).getByText('urlRedirects.columnRefused')).toBeInTheDocument();
    expect(within(rows[3]!).getByText('urlRedirects.outcome.created')).toBeInTheDocument();
    expect(within(rows[3]!).getByText(UR('warnings.URL_REDIRECT_SHADOWS_LIVE_PAGE'))).toBeInTheDocument();
    expect(within(rows[5]!).getByText('urlRedirects.outcome.skipped_read_only')).toBeInTheDocument();
    // A token in the details picks the code's own sentence.
    expect(within(rows[6]!).getByText(UR('errors.URL_REDIRECT_CHAIN.keep_remainder'))).toBeInTheDocument();
    // Refused rows do not stop the run: nothing says the file was rolled back.
    expect(screen.queryByText('rolledBack')).toBeNull();
  });

  it('applies the checked file, then points to the Imports screen to undo it', async () => {
    renderPage();
    const c = await card();
    fireEvent.change(c.getByLabelText('urlRedirects.checkFile'), { target: { files: [csvFile()] } });
    fireEvent.click(await c.findByRole('button', { name: 'urlRedirects.apply' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
    expect(api.post.mock.calls[1]?.[0]).toBe('/api/v1/admin/import/url-redirects?fileName=redirects.csv');
    expect(api.post.mock.calls[1]?.[1]).toBe('source,target_type,target\n/a,path,/b\n');
    expect(await c.findByRole('link', { name: 'urlRedirects.openImports' })).toHaveAttribute('href', '/url-redirects/imports');
    expect(c.queryByRole('button', { name: 'urlRedirects.apply' })).toBeNull();
  });

  it('discards a checked file without applying it', async () => {
    renderPage();
    const c = await card();
    fireEvent.change(c.getByLabelText('urlRedirects.checkFile'), { target: { files: [csvFile()] } });
    fireEvent.click(await c.findByRole('button', { name: 'urlRedirects.cancel' }));
    expect(c.queryByRole('button', { name: 'urlRedirects.apply' })).toBeNull();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('offers only the export to an operator who may only read', async () => {
    api.get.mockImplementation(async () => ({ data: { entities: [{ ...entities[0], canImport: false }] } }));
    renderPage(['url_redirects:read']);
    const c = await card();
    expect(c.queryByLabelText('urlRedirects.checkFile')).toBeNull();
    expect(c.getByText('exportCsv')).toBeInTheDocument();
  });
});
