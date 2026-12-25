import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { adminSession, renderWithSession } from '../../helpers/render-with-session';

/**
 * Spec 216 (FR-040; coordinator ruling on T032, 2026-12-23) — a products file with SEO columns, checked
 * through a profile that allows them while the SEO module is off, is refused `400 VALIDATION_FAILED`
 * whose message stays English (the platform never localises that code). Each header issue carries
 * `code: 'seo_switched_off'` and its `column`, and the import screen words that refusal itself, in the
 * operator's language, saying the SEO module is off and naming the columns.
 */
const entities = [{ name: 'products', exportHeader: ['id'], importHeader: ['sku'], canExport: true, canImport: true }];
const profile = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Magento',
  entity: 'products',
  sourceLanguageForGlobal: null,
  localeMapping: [],
  allowSeoColumns: true,
  createdAt: '2026-12-23T10:00:00.000Z',
  updatedAt: '2026-12-23T10:00:00.000Z',
};

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { ...actual.apiClient, ...api },
    // Spec 216 — the screen reads module presence: `seo` is off in this file.
    useModulePresence: () => ({ isPresent: (id: string): boolean => id !== 'seo' }),
  };
});
const { ApiError } = await import('@endora-commerce/admin-kit/lib');
const { default: ImportExportPage } = await import('../../../../packages/modules/import_export/src/admin/pages/ImportExportPage');

function bundle(language: 'en' | 'pl'): Bundle {
  const read = (module: string) =>
    JSON.parse(readFileSync(resolve(process.cwd(), `../packages/modules/${module}/i18n/${language}.json`), 'utf8')) as Record<string, string>;
  return { import_export: read('import_export') };
}

function csvFile(): File {
  const text = 'sku,seo:title,seo:ogTitle@pl_retail\nA,x,y\n';
  const file = new File([text], 'products.csv', { type: 'text/csv' });
  Object.defineProperty(file, 'text', { value: async () => text });
  return file;
}

const issue = (column: string) => ({
  path: 'header',
  issue: `${column}: SEO is switched off; remove the column or use a profile that does not allow SEO columns`,
  code: 'seo_switched_off',
  column,
});

beforeEach(() => {
  api.get.mockImplementation(async (url: string) => {
    if (url === '/api/v1/admin/import-export/entities') return { data: { entities } };
    if (url.startsWith('/api/v1/admin/import-export/profiles')) return { data: [profile] };
    if (url === '/api/v1/admin/import-export/channel-targets') return { data: [] };
    throw new Error(`unexpected GET ${url}`);
  });
  api.post.mockImplementation(async () => {
    throw new ApiError(400, {
      error: {
        code: 'VALIDATION_FAILED',
        message: 'The products file is not valid: seo:title: SEO is switched off; …',
        details: [issue('seo:title'), issue('seo:ogTitle@pl_retail')],
      },
    });
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

async function check(language: 'en' | 'pl'): Promise<HTMLElement> {
  renderWithSession(<MemoryRouter><ImportExportPage /></MemoryRouter>, { session: adminSession({ permissions: ['catalog:write'] }), bundle: bundle(language) });
  const title = await screen.findByText(language === 'pl' ? 'Produkty' : 'Products');
  const card = title.closest('[data-entity]');
  if (!(card instanceof HTMLElement)) throw new Error('no products card');
  // The profile list arrives after the card; choose the profile once its option is there.
  await within(card).findByRole('option', { name: profile.name });
  fireEvent.change(within(card).getByLabelText(language === 'pl' ? 'Profil importu' : 'Import profile'), { target: { value: profile.id } });
  const file = within(card).getByLabelText(language === 'pl' ? 'Sprawdź CSV' : 'Check CSV');
  fireEvent.change(file, { target: { files: [csvFile()] } });
  return card;
}

describe('the products import screen words the SEO-off refusal (216)', () => {
  it('says in Polish that the SEO module is off and names the columns', async () => {
    const card = await check('pl');
    expect(
      await within(card).findByText(
        'Moduł SEO jest wyłączony, więc profil zezwalający na kolumny SEO nie może zaimportować tego pliku. Kolumny: seo:title, seo:ogTitle@pl_retail. Usuń kolumny SEO z pliku albo włącz moduł SEO.',
      ),
    ).toBeTruthy();
  });

  it('says it in English too', async () => {
    const card = await check('en');
    expect(
      await within(card).findByText(
        'The SEO module is switched off, so a profile that allows SEO columns cannot import this file. Columns: seo:title, seo:ogTitle@pl_retail. Remove the SEO columns from the file, or switch the SEO module on.',
      ),
    ).toBeTruthy();
  });
});
