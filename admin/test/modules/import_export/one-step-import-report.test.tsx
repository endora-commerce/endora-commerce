import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { adminSession, renderWithSession } from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';

/**
 * `specs/214-category-url-keys/` — the one-step import (every entity but products and URL
 * redirects, which have step flows of their own) shows what the report holds besides the count:
 * the cells that were refused while the rest of their row applied (`fieldErrors`, a category URL
 * key that is taken, say) and the run's warnings (a URL key over a redirect's source), each by its
 * row number. The server counts `fieldErrors`' and `errors`' rows the way a spreadsheet does (the
 * header is row 1) and passes `warnings` on with the owner's 0-based `index`, which the screen
 * converts so one row carries one number in both lists.
 *
 * The empty file, the import that went through only in part and the rolled-back file each say so
 * in their own words.
 */

const entities = [
  { name: 'categories', exportHeader: ['id', 'slug'], importHeader: ['slug', 'name'], canExport: true, canImport: true },
];

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { ...actual.apiClient, ...api },
    // Spec 216 — the screen reads module presence; every module is present here.
    useModulePresence: () => ({ isPresent: (): boolean => true }),
  };
});

const { default: ImportExportPage } = await import('../../../../packages/modules/import_export/src/admin/pages/ImportExportPage');

function readBundle(language: 'en' | 'pl'): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `../packages/modules/import_export/i18n/${language}.json`), 'utf8'),
  ) as Record<string, string>;
}

/** Every key resolves to itself; the sentences that carry a row keep their parameters. */
function keyBundle(): Bundle {
  const entries: Record<string, string> = {};
  for (const key of Object.keys(readBundle('en'))) entries[key] = key;
  entries['report.warning.urlKeyShadowsRedirect'] = 'urlKeyShadowsRedirect {row} {column} {key} {rules}';
  entries['report.warning.genericRow'] = 'genericRow {row} {kind}';
  entries['report.warning.generic'] = 'generic {kind}';
  entries['importedPartial'] = 'importedPartial {count} {refused}';
  entries['importedWithWarnings'] = 'importedWithWarnings {count} {warnings}';
  entries['report.more'] = 'report.more {count}';
  return { import_export: entries };
}

function renderPage(): void {
  renderWithSession(<MemoryRouter><ImportExportPage /></MemoryRouter>, {
    session: adminSession({ permissions: ['catalog:read', 'catalog:write'] }),
    bundle: keyBundle(),
  });
}

async function categoriesCard(): Promise<HTMLElement> {
  const title = await screen.findByText('entity.categories');
  const root = title.closest('[data-entity]');
  if (!(root instanceof HTMLElement)) throw new Error('no categories card');
  return root;
}

function csvFile(): File {
  const body = 'slug,name\ntools,Tools\n';
  const file = new File([body], 'categories.csv', { type: 'text/csv' });
  Object.defineProperty(file, 'text', { value: async () => body });
  return file;
}

function upload(card: ReturnType<typeof within>): void {
  fireEvent.change(card.getByLabelText('importCsv'), { target: { files: [csvFile()] } });
}

function respondWith(report: unknown): void {
  api.post.mockImplementation(async (url: string) => {
    if (url === '/api/v1/admin/import/categories') return { data: report };
    throw new Error(`unexpected POST ${url}`);
  });
}

/** Each body row of a table, as the text of its cells. */
function bodyRows(table: HTMLElement): string[][] {
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent ?? ''));
}

const partialReport = {
  imported: 3,
  errors: [],
  fieldErrors: [
    { rowNumber: 2, column: 'urlKey@retail', code: 'CATEGORY_URL_KEY_TAKEN' },
    { rowNumber: 3, column: 'slug', code: 'CATEGORY_SLUG_TAKEN' },
    { rowNumber: 4, column: 'urlKey@retail/en', code: 'limit_reached' },
    { rowNumber: 4, column: 'urlKey@b2b', code: 'SOME_FUTURE_CODE' },
  ],
  warnings: [
    { kind: 'url_key_shadows_redirect', index: 0, column: 'urlKey@retail/en', key: 'drills', ruleIds: ['r-1', 'r-2'] },
    { kind: 'some_future_warning', index: 2, notKnownHere: { nested: true } },
    { kind: 'another_future_warning' },
  ],
};

beforeEach(() => {
  api.get.mockImplementation(async (url: string) => {
    if (url === '/api/v1/admin/import-export/entities') return { data: { entities } };
    if (url.startsWith('/api/v1/admin/import-export/profiles')) return { data: [] };
    throw new Error(`unexpected GET ${url}`);
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('One-step import report (spec 214)', () => {
  it('lists the refused cells by spreadsheet row, column and reason, and says the import went through in part', async () => {
    respondWith(partialReport);
    renderPage();
    const root = await categoriesCard();
    const card = within(root);
    upload(card);

    const table = await card.findByRole('table', { name: 'report.fieldErrors.title' });
    expect(bodyRows(table)).toEqual([
      ['2', 'urlKey@retail', 'fieldError.CATEGORY_URL_KEY_TAKEN'],
      ['3', 'slug', 'fieldError.CATEGORY_SLUG_TAKEN'],
      ['4', 'urlKey@retail/en', 'fieldError.limit_reached'],
      // A code the screen has no label for is shown as it came.
      ['4', 'urlKey@b2b', 'SOME_FUTURE_CODE'],
    ]);
    const status = card.getByTestId('entity-import-status');
    expect(status.textContent).toBe('importedPartial 3 4');
    expect(status).toHaveAttribute('data-tone', 'warning');
    // Not a rolled-back file: rows were imported.
    expect(card.queryByText('rolledBack')).toBeNull();
  });

  it('lists the warnings with the 1-based spreadsheet row of the 0-based index, and an unknown kind generically', async () => {
    respondWith(partialReport);
    renderPage();
    const card = within(await categoriesCard());
    upload(card);

    const list = await card.findByRole('list', { name: 'report.warnings.title' });
    const items = within(list).getAllByRole('listitem').map((item) => item.textContent);
    expect(items).toEqual([
      // index 0 is the first data row: row 2 of the file, under the header.
      'urlKeyShadowsRedirect 2 urlKey@retail/en drills 2',
      'genericRow 4 some_future_warning',
      'generic another_future_warning',
    ]);
  });

  it('has no axe violations with refused cells and warnings listed', async () => {
    respondWith(partialReport);
    renderPage();
    const root = await categoriesCard();
    upload(within(root));
    await within(root).findByRole('table', { name: 'report.fieldErrors.title' });
    await expectNoAxeViolations(root);
  });

  it('says a file with no data row imported nothing, without a success tone', async () => {
    respondWith({ imported: 0, errors: [] });
    renderPage();
    const card = within(await categoriesCard());
    upload(card);

    const status = card.getByTestId('entity-import-status');
    await waitFor(() => expect(status.textContent).toBe('importedNone'));
    expect(status).toHaveAttribute('data-tone', 'info');
    expect(card.queryByRole('table')).toBeNull();
    expect(card.queryByRole('list', { name: 'report.warnings.title' })).toBeNull();
  });

  it('counts the warnings of an import that went through whole', async () => {
    respondWith({ imported: 5, errors: [], warnings: [partialReport.warnings[0]] });
    renderPage();
    const card = within(await categoriesCard());
    upload(card);

    const status = card.getByTestId('entity-import-status');
    await waitFor(() => expect(status.textContent).toBe('importedWithWarnings 5 1'));
    expect(status).toHaveAttribute('data-tone', 'success');
    expect(await card.findByRole('list', { name: 'report.warnings.title' })).toBeTruthy();
    expect(card.queryByRole('table', { name: 'report.fieldErrors.title' })).toBeNull();
  });

  it('keeps a rolled-back file a warning banner, with its row errors in a labelled table', async () => {
    respondWith({ imported: 0, errors: [{ rowNumber: 2, reason: 'unknown parent_slug: x' }, { rowNumber: 5, reason: 'bad row' }] });
    renderPage();
    const root = await categoriesCard();
    const card = within(root);
    upload(card);

    await waitFor(() => expect(root.querySelector('[data-slot="alert"][data-variant="warning"]')?.textContent).toBe('rolledBack'));
    const table = card.getByRole('table', { name: 'report.rowErrors.title' });
    expect(bodyRows(table)).toEqual([
      ['2', 'unknown parent_slug: x'],
      ['5', 'bad row'],
    ]);
    // The sentence that nothing was saved is announced once: by the status region beside the
    // trigger, which was mounted before it had text. The banner shows it and announces nothing.
    const live = Array.from(root.querySelectorAll('[role="status"], [role="alert"], [aria-live]')).filter(
      (region) => region.getAttribute('aria-live') !== 'off' && (region.textContent ?? '').includes('rolledBack'),
    );
    expect(live).toEqual([card.getByTestId('entity-import-status')]);
    expect(card.getByTestId('entity-import-status').textContent).toBe('rolledBack');
    // Shown once: the status region carries it for screen readers only.
    expect(card.getByTestId('entity-import-status')).toHaveClass('sr-only');
    expect(root.querySelector('[data-slot="alert"][data-variant="warning"]')).not.toHaveAttribute('role');
    await expectNoAxeViolations(root);
  });

  it('announces only the status sentence: the lists below it are no live region', async () => {
    respondWith(partialReport);
    renderPage();
    const card = within(await categoriesCard());
    upload(card);

    const list = await card.findByRole('list', { name: 'report.warnings.title' });
    const table = card.getByRole('table', { name: 'report.fieldErrors.title' });
    for (const element of [list, table]) {
      expect(element.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
    }
  });

  it('shows the first 100 entries of each list, then how many more there are in the whole list', async () => {
    const fieldErrors = Array.from({ length: 1234 }, (_, i) => ({ rowNumber: i + 2, column: 'urlKey@retail', code: 'limit_reached' }));
    const warnings = Array.from({ length: 101 }, (_, i) => ({ kind: 'some_future_warning', index: i }));
    const errors = Array.from({ length: 150 }, (_, i) => ({ rowNumber: i + 2, reason: `bad row ${i}` }));
    respondWith({ imported: 1234, errors: [], fieldErrors, warnings });
    renderPage();
    const card = within(await categoriesCard());
    upload(card);

    const table = await card.findByRole('table', { name: 'report.fieldErrors.title' });
    const rows = bodyRows(table);
    expect(rows).toHaveLength(100);
    expect(rows[0]?.[0]).toBe('2');
    expect(rows[99]?.[0]).toBe('101');
    expect(card.getByText('report.more 1134')).toBeTruthy();
    const list = card.getByRole('list', { name: 'report.warnings.title' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(100);
    expect(card.getByText('report.more 1')).toBeTruthy();
    // The status counts the whole list, not the rows shown.
    expect(card.getByTestId('entity-import-status').textContent).toBe('importedPartial 1234 1234');

    respondWith({ imported: 0, errors });
    upload(card);
    const rowErrors = await card.findByRole('table', { name: 'report.rowErrors.title' });
    expect(bodyRows(rowErrors)).toHaveLength(100);
    expect(card.getByText('report.more 50')).toBeTruthy();
  });

  it('shows no "more" line for a list of exactly 100', async () => {
    const fieldErrors = Array.from({ length: 100 }, (_, i) => ({ rowNumber: i + 2, column: 'slug', code: 'CATEGORY_SLUG_TAKEN' }));
    respondWith({ imported: 100, errors: [], fieldErrors });
    renderPage();
    const card = within(await categoriesCard());
    upload(card);

    const table = await card.findByRole('table', { name: 'report.fieldErrors.title' });
    expect(bodyRows(table)).toHaveLength(100);
    expect(card.queryByText(/^report\.more/)).toBeNull();
  });

  it('drops the previous report when another file is uploaded', async () => {
    respondWith(partialReport);
    renderPage();
    const card = within(await categoriesCard());
    upload(card);
    await card.findByRole('table', { name: 'report.fieldErrors.title' });

    respondWith({ imported: 1, errors: [] });
    upload(card);
    await waitFor(() => expect(card.getByTestId('entity-import-status').textContent).toBe('imported'));
    expect(card.queryByRole('table', { name: 'report.fieldErrors.title' })).toBeNull();
    expect(card.queryByRole('list', { name: 'report.warnings.title' })).toBeNull();
  });
});

describe('The report copy ships in English and Polish', () => {
  const keys = [
    'importedNone',
    'importedPartial',
    'importedWithWarnings',
    'report.rowErrors.title',
    'report.fieldErrors.title',
    'report.fieldErrors.column',
    'report.warnings.title',
    'report.more',
    'report.warning.urlKeyShadowsRedirect',
    'report.warning.genericAt',
    'report.warning.genericRow',
    'report.warning.genericColumn',
    'report.warning.generic',
    'fieldError.CATEGORY_URL_KEY_TAKEN',
    'fieldError.CATEGORY_SLUG_TAKEN',
    'fieldError.limit_reached',
  ];
  const placeholders = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? '').sort();

  it('titles the warnings neutrally: a warning may say that data was skipped', () => {
    expect(readBundle('en')['report.warnings.title']).toBe('Warnings');
    expect(readBundle('pl')['report.warnings.title']).toBe('Ostrzeżenia');
  });

  it('has every key in both bundles, with the same parameters', () => {
    const en = readBundle('en');
    const pl = readBundle('pl');
    for (const key of keys) {
      expect(en[key], `en ${key}`).toBeTruthy();
      expect(pl[key], `pl ${key}`).toBeTruthy();
      expect(placeholders(pl[key] ?? ''), key).toEqual(placeholders(en[key] ?? ''));
    }
  });
});
