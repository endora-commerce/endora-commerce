import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { adminSession, modulePresence, renderWithSession } from '../../helpers/render-with-session';

/**
 * Spec 216 (FR-045; coordinator ruling and review of #2987, 2026-12-23) — every import refuses a file
 * that is not UTF-8 with `400 VALIDATION_FAILED`, the issue carrying `code: 'not_utf8'` and `row`, and
 * each import surface words that refusal itself in the operator's language: the one-step import
 * (`ImportExportPage`: categories and stock — every importable entity but products and URL redirects,
 * orders and customers being export-only), the products import and the URL redirects import.
 *
 * The real upload path: no `apiClient` stand-in. The kit's client posts through the global `fetch`,
 * stubbed here as the server — it answers `not_utf8` for exactly the bodies a strict UTF-8 decode
 * refuses, as `decodeCsvBody` does — and the test holds that the bytes it received are the
 * operator's cp1250 file, unchanged, and that a valid UTF-8 file carrying U+FFFD is not refused.
 */
const entities = [
  { name: 'categories', exportHeader: ['id'], importHeader: ['slug'], canExport: true, canImport: true },
  { name: 'stock', exportHeader: ['product_sku'], importHeader: ['product_sku'], canExport: true, canImport: true },
  { name: 'products', exportHeader: ['id'], importHeader: ['sku'], canExport: true, canImport: true },
  { name: 'url-redirects', exportHeader: ['source'], importHeader: ['source'], canExport: true, canImport: true },
  { name: 'product-reviews', exportHeader: ['sku'], importHeader: ['sku'], canExport: true, canImport: true },
];
const profile = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Default',
  entity: 'products',
  sourceLanguageForGlobal: null,
  localeMapping: [],
  allowSeoColumns: false,
  createdAt: '2026-12-23T10:00:00.000Z',
  updatedAt: '2026-12-23T10:00:00.000Z',
};

const { default: ImportExportPage } = await import('../../../../packages/modules/import_export/src/admin/pages/ImportExportPage');

const bundles = (language: 'en' | 'pl'): Bundle => ({
  import_export: JSON.parse(readFileSync(resolve(process.cwd(), `../packages/modules/import_export/i18n/${language}.json`), 'utf8')) as Record<string, string>,
});
const sentence = {
  pl: 'Plik nie jest w UTF-8 (wiersz 3). Zapisz go w Excelu jako „CSV UTF-8 (rozdzielany przecinkami)” i wgraj ponownie.',
  en: 'The file is not UTF-8 (row 3). Save it in Excel as "CSV UTF-8 (Comma delimited)" and upload it again.',
};

// `sku,name`, a row, then "Wiertarka ł" in cp1250 (`ł` = 0xB3, not UTF-8) on the third row.
const CP1250 = new Uint8Array([...new TextEncoder().encode('sku,name\nA-1,ok\nA-2,Wiertarka '), 0xb3, 0x0a]);

const received: Uint8Array[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const emptyReport = { imported: 1, errors: [], dryRun: true, summary: { created: 1, updated: 0, unchanged: 0, deleted: 0, skipped: 0, refused: 0 }, rows: [] };

async function bytesOf(body: unknown): Promise<Uint8Array> {
  if (!(body instanceof Blob)) throw new Error(`the screen posted ${typeof body}, not the file`);
  return new Uint8Array(await body.arrayBuffer());
}

/** The server: a strict UTF-8 decode, as `decodeCsvBody` (`routes.ts`); 0xB3 sits on row 3. */
const server = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  if ((init?.method ?? 'GET') === 'GET') {
    if (url.endsWith('/api/v1/admin/import-export/entities')) return json(200, { data: { entities } });
    if (url.includes('/api/v1/admin/import-export/profiles')) return json(200, { data: [profile] });
    if (url.includes('/api/v1/admin/import-export/channel-targets')) return json(200, { data: [] });
    return json(404, { error: { code: 'NOT_FOUND', message: url } });
  }
  const bytes = await bytesOf(init?.body);
  received.push(bytes);
  expect(new Headers(init?.headers).get('Content-Type')).toBe('text/csv');
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return json(400, {
      error: {
        code: 'VALIDATION_FAILED',
        message: 'The file is not UTF-8: row 3 holds a character that is not valid UTF-8. Save the file as "CSV UTF-8" and upload it again.',
        details: [{ path: 'body', issue: 'row 3: not valid UTF-8', code: 'not_utf8', row: 3 }],
      },
    });
  }
  return json(200, { data: emptyReport });
});

function csvFile(bytes: Uint8Array<ArrayBuffer>): File {
  // `application/vnd.ms-excel`: the type Windows gives a .csv — the screen names `text/csv` itself.
  return new File([bytes], 'file.csv', { type: 'application/vnd.ms-excel' });
}

beforeEach(() => {
  received.length = 0;
  vi.stubGlobal('fetch', server);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function card(language: 'en' | 'pl', entity: string): Promise<ReturnType<typeof within>> {
  const name = bundles(language).import_export![`entity.${entity}`]!;
  const title = await screen.findByText(name);
  const root = title.closest('[data-entity]');
  if (!(root instanceof HTMLElement)) throw new Error(`no ${entity} card`);
  return within(root);
}

function render(language: 'en' | 'pl'): void {
  renderWithSession(<MemoryRouter><ImportExportPage /></MemoryRouter>, {
    session: adminSession({ permissions: ['catalog:write', 'catalog:read', 'inventory:write', 'inventory:read', 'url_redirects:write', 'url_redirects:read', 'product_reviews:import', 'product_reviews:read'] }),
    bundle: bundles(language),
    // The screen reads module presence since PR-4a (the products export's SEO column choice).
    presence: modulePresence({ present: ['import_export', 'catalog', 'inventory', 'url_redirects', 'seo', 'product_reviews'] }),
  });
}

/** Drives one screen's own upload control with `file`. */
async function upload(language: 'en' | 'pl', entity: string, file: File): Promise<ReturnType<typeof within>> {
  const t = bundles(language).import_export!;
  render(language);
  const c = await card(language, entity);
  if (entity === 'products') {
    await c.findByRole('option', { name: profile.name });
    fireEvent.change(c.getByLabelText(t['products.profile']!), { target: { value: profile.id } });
    fireEvent.change(c.getByLabelText(t['products.checkFile']!), { target: { files: [file] } });
  } else if (entity === 'url-redirects' || entity === 'product-reviews') {
    fireEvent.change(c.getByLabelText(t['urlRedirects.checkFile']!), { target: { files: [file] } });
  } else {
    fireEvent.change(c.getByLabelText(t['importCsv']!), { target: { files: [file] } });
  }
  return c;
}

const screens = ['categories', 'stock', 'products', 'url-redirects', 'product-reviews'];

describe('every import screen sends the file as its bytes and words the not-UTF-8 refusal (216)', () => {
  for (const language of ['pl', 'en'] as const) {
    it.each(screens)(`%s: a cp1250 file is refused, worded in ${language}`, async (entity) => {
      const c = await upload(language, entity, csvFile(CP1250));
      expect(await c.findByText(sentence[language])).toBeTruthy();
      expect(received.map((bytes) => Array.from(bytes))).toEqual([Array.from(CP1250)]);
    });
  }

  it.each(screens)('%s: a valid UTF-8 file carrying U+FFFD is not refused', async (entity) => {
    const bytes = new TextEncoder().encode('sku,name\nA-1,Wiertarka \uFFFD\n');
    const c = await upload('en', entity, csvFile(bytes));
    await waitFor(() => expect(received.map((received) => Array.from(received))).toEqual([Array.from(bytes)]));
    expect(c.queryByText(sentence.en)).toBeNull();
    expect(c.queryByText(/not UTF-8/)).toBeNull();
  });
});
