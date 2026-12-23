// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { ImportProfile } from '@endora-commerce/contracts';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };

/**
 * Spec 216, US1 / US3 (T084; FR-004, FR-011, FR-040; `contracts/products-csv-seo.md` §2, §4) — the
 * products import report's SEO additions: `seo_columns_ignored` and `seo_display_length` worded with
 * their column names, counts and first rows; an unknown warning kind worded generically; and the SEO
 * cells' refusal codes (`too_long`, `unsafe_url`, `inherit_at_global`, `not_supported`) as sentences,
 * in English and in Polish. While `seo` is off, the ignored-columns warning does not send the
 * operator to a profile setting the dialog no longer shows.
 */

const postSpy = vi.fn();
const presence = { seo: true };

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: vi.fn(),
      post: (...args: unknown[]) => postSpy(...args),
      patch: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
    },
    useModulePresence: () => ({ isPresent: (id: string): boolean => (id === 'seo' ? presence.seo : true) }),
  };
});

const { ProductsImport } = await import('./ProductsImport.js');

const enBundle = en as Record<string, string>;
const plBundle = pl as Record<string, string>;

function tr(key: string, values: Record<string, string | number> = {}, bundle: Record<string, string> = enBundle): string {
  const raw = bundle[key];
  if (raw === undefined) throw new Error(`missing import_export key ${key}`);
  return raw.replace(/\{(\w+)\}/g, (_m, name: string) => String(values[name] ?? `{${name}}`));
}

const PROFILE: ImportProfile = {
  id: '22222222-2222-4222-8222-222222222201',
  name: 'PIM nightly',
  entity: 'products',
  sourceLanguageForGlobal: null,
  localeMapping: [],
  allowSeoColumns: false,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

const SEO_IGNORED = {
  kind: 'seo_columns_ignored',
  columns: ['seo:title', 'seo:description@pl_b2b'],
  cells: 1830,
  profileSetting: 'allowSeoColumns',
};
const SEO_LENGTH = { kind: 'seo_display_length', column: 'seo:title@pl_retail/pl-PL', limit: 60, rows: 412, firstRows: [2, 7, 9] };
const UNKNOWN = { kind: 'some_future_kind' };

const REPORT = {
  imported: 3,
  dryRun: true,
  errors: [],
  cellCounts: [],
  warnings: [SEO_IGNORED, SEO_LENGTH, UNKNOWN],
  fieldErrors: [
    { rowNumber: 2, column: 'seo:title', code: 'too_long' },
    { rowNumber: 3, column: 'seo:ogImageUrl', code: 'unsafe_url' },
    { rowNumber: 4, column: 'seo:description', code: 'inherit_at_global' },
    { rowNumber: 5, column: 'seo:ogTitle@pl_b2b', code: 'not_supported' },
  ],
};

async function checkFile(language: 'en' | 'pl' = 'en'): Promise<HTMLElement> {
  const user = userEvent.setup();
  const { container } = render(
    <TranslationProvider language={language} initialBundle={{ import_export: language === 'pl' ? plBundle : enBundle }}>
      <ProductsImport profiles={[PROFILE]} profilesLoading={false} />
    </TranslationProvider>,
  );
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  if (input === null) throw new Error('no file input');
  await waitFor(() => expect(input.disabled).toBe(false));
  await user.upload(input, new File(['sku,seo:title\nA,Drill\n'], 'products.csv', { type: 'text/csv' }));
  await waitFor(() => expect(postSpy).toHaveBeenCalled());
  const bundle = language === 'pl' ? plBundle : enBundle;
  return screen.findByRole('list', { name: tr('report.warnings.title', {}, bundle) });
}

beforeEach(() => {
  presence.seo = true;
  postSpy.mockReset();
  postSpy.mockResolvedValue({ data: REPORT });
});

afterEach(() => {
  cleanup();
});

describe('ProductsImport — the SEO report additions', () => {
  it('words seo_columns_ignored with the columns, the cell count and the profile setting', async () => {
    const list = await checkFile();
    expect(within(list).getByText(tr('report.warning.seoColumnsIgnored', { columns: 'seo:title, seo:description@pl_b2b', cells: 1830 }))).not.toBeNull();
  });

  it('words seo_display_length with the column, the limit, the row count and the first rows', async () => {
    const list = await checkFile();
    expect(
      within(list).getByText(
        tr('report.warning.seoDisplayLength', { column: 'seo:title@pl_retail/pl-PL', limit: 60, rows: 412, firstRows: '2, 7, 9' }),
      ),
    ).not.toBeNull();
  });

  it('words an unknown warning kind generically', async () => {
    const list = await checkFile();
    expect(within(list).getByText(tr('report.warning.generic', { kind: 'some_future_kind' }))).not.toBeNull();
  });

  it('while seo is off, says the columns were ignored without pointing at the hidden profile setting', async () => {
    presence.seo = false;
    const list = await checkFile();
    const sentence = tr('report.warning.seoColumnsIgnoredSeoOff', { columns: 'seo:title, seo:description@pl_b2b', cells: 1830 });
    expect(within(list).getByText(sentence)).not.toBeNull();
    expect(sentence).not.toContain(tr('importProfiles.field.allowSeoColumns'));
    expect(within(list).queryByText(tr('report.warning.seoColumnsIgnored', { columns: 'seo:title, seo:description@pl_b2b', cells: 1830 }))).toBeNull();
  });

  it('words each SEO refusal code of the refused cells', async () => {
    await checkFile();
    const table = screen.getByRole('table', { name: tr('products.fieldErrors.title.check') });
    for (const code of ['too_long', 'unsafe_url', 'inherit_at_global', 'not_supported']) {
      expect(within(table).getByText(tr(`fieldError.${code}`))).not.toBeNull();
      expect(within(table).queryByText(code)).toBeNull();
    }
  });

  it('words the warnings and the refusal codes in Polish', async () => {
    const list = await checkFile('pl');
    expect(
      within(list).getByText(tr('report.warning.seoColumnsIgnored', { columns: 'seo:title, seo:description@pl_b2b', cells: 1830 }, plBundle)),
    ).not.toBeNull();
    expect(
      within(list).getByText(
        tr('report.warning.seoDisplayLength', { column: 'seo:title@pl_retail/pl-PL', limit: 60, rows: 412, firstRows: '2, 7, 9' }, plBundle),
      ),
    ).not.toBeNull();
    const table = screen.getByRole('table', { name: tr('products.fieldErrors.title.check', {}, plBundle) });
    for (const code of ['too_long', 'unsafe_url', 'inherit_at_global', 'not_supported']) {
      const sentence = tr(`fieldError.${code}`, {}, plBundle);
      expect(sentence).not.toBe(tr(`fieldError.${code}`));
      expect(within(table).getByText(sentence)).not.toBeNull();
    }
  });

  it('words the switched-off warning in Polish', async () => {
    presence.seo = false;
    const list = await checkFile('pl');
    const sentence = tr('report.warning.seoColumnsIgnoredSeoOff', { columns: 'seo:title, seo:description@pl_b2b', cells: 1830 }, plBundle);
    expect(sentence).not.toBe(tr('report.warning.seoColumnsIgnoredSeoOff', { columns: 'seo:title, seo:description@pl_b2b', cells: 1830 }));
    expect(within(list).getByText(sentence)).not.toBeNull();
  });

  // A check saves nothing, so its refused cells are titled in the future tense; after Apply, in the
  // past. The English title says neither, so it reads the same on both.
  it('titles the refused cells in the future tense on a check and in the past tense after Apply, in Polish', async () => {
    await checkFile('pl');
    const checkTitle = tr('products.fieldErrors.title.check', {}, plBundle);
    const appliedTitle = tr('products.fieldErrors.title.applied', {}, plBundle);
    expect(checkTitle).not.toBe(appliedTitle);
    expect(screen.getByRole('table', { name: checkTitle })).not.toBeNull();
    expect(screen.queryByRole('table', { name: appliedTitle })).toBeNull();
    postSpy.mockResolvedValue({ data: { ...REPORT, dryRun: false } });
    await userEvent.setup().click(screen.getByRole('button', { name: tr('products.apply', {}, plBundle) }));
    expect(await screen.findByRole('table', { name: appliedTitle })).not.toBeNull();
    expect(screen.queryByRole('table', { name: checkTitle })).toBeNull();
  });

  it('keeps the English refused-cells title, which is true on a check and after Apply', () => {
    expect(tr('products.fieldErrors.title.check')).toBe(tr('report.fieldErrors.title'));
    expect(tr('products.fieldErrors.title.applied')).toBe(tr('report.fieldErrors.title'));
  });

  it('has no axe violations with the report shown', async () => {
    await checkFile();
    const result = await axe.run(document.body, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });
});
