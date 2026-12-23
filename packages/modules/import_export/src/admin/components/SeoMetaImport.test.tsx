// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import axe from 'axe-core';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };

/**
 * Spec 216, US4 (T092; FR-020 – FR-027, FR-045, FR-050; `contracts/seo-meta-sheet.md` §1, §6;
 * `contracts/admin-api.md` §1, §3) — the SEO metadata sheet's import in the centre. The file is
 * checked first (`POST /api/v1/admin/import/seo_meta?dryRun=true`, the file's bytes as `text/csv`),
 * the counts by outcome — `removed` included — the refused rows, the refused cells and the warnings
 * are shown, and **Apply** posts the same file for real. After an apply that changed anything, a link
 * says undo is on the SEO screen, at `/seo#recent-imports`. A file that is not UTF-8 is worded as
 * every other import words it.
 *
 * The routes are not on this branch yet; the answers below are the contract's report (§6), as the
 * centre maps it: spreadsheet row numbers, `outcomes` and `importId` passed through.
 */

const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: vi.fn(),
      post: (...args: unknown[]) => postSpy(...args),
      patch: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
    },
    useModulePresence: () => ({ isPresent: (): boolean => true }),
  };
});

const { SeoMetaImport } = await import('./SeoMetaImport.js');

const enBundle = en as Record<string, string>;
const plBundle = pl as Record<string, string>;

function tr(
  key: string,
  values: Record<string, string | number> = {},
  bundle: Record<string, string> = enBundle,
): string {
  const raw = bundle[key];
  if (raw === undefined) throw new Error(`missing import_export key ${key}`);
  return raw.replace(/\{(\w+)\}/g, (_m, name: string) => String(values[name] ?? `{${name}}`));
}

const IMPORT_ID = '00000000-0000-4000-8000-0000000216e1';

/** `contracts/seo-meta-sheet.md` §6, as the centre answers it. */
function report(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    dryRun: true,
    imported: 1183,
    outcomes: { created: 400, updated: 780, removed: 3, unchanged: 312, refused: 2 },
    importId: null,
    errors: [
      { rowNumber: 14, reason: 'not_found', code: 'not_found' },
      { rowNumber: 15, reason: 'ambiguous_language', code: 'ambiguous_language' },
    ],
    fieldErrors: [{ rowNumber: 22, column: 'ogImageUrl', code: 'unsafe_url' }],
    warnings: [
      { kind: 'seo_display_length', column: 'title', limit: 60, rows: 37, firstRows: [3, 8] },
      { kind: 'language_not_offered', language: 'de-DE', rows: 12 },
      { kind: 'key_differs', rowNumber: 40 },
    ],
    ...overrides,
  };
}

function renderImport(language: 'en' | 'pl' = 'en'): ReturnType<typeof render> {
  return render(
    <MemoryRouter>
      <TranslationProvider
        language={language}
        initialBundle={{ import_export: language === 'pl' ? plBundle : enBundle }}
      >
        <SeoMetaImport />
      </TranslationProvider>
    </MemoryRouter>,
  );
}

const csv = (): File =>
  new File(['entity_type,key,language,title\ncategory,tools,pl-PL,Narzędzia\n'], 'seo-meta.csv', {
    type: 'text/csv',
  });

async function check(language: 'en' | 'pl' = 'en'): Promise<void> {
  const bundle = language === 'pl' ? plBundle : enBundle;
  const input = screen.getByLabelText(tr('seoMeta.checkFile', {}, bundle)) as HTMLInputElement;
  await userEvent.upload(input, csv());
}

beforeEach(() => {
  postSpy.mockReset();
  postSpy.mockResolvedValue({ data: report() });
});

afterEach(() => cleanup());

describe('the SEO metadata sheet import (T092)', () => {
  it('checks the file first: a dry run of its bytes, nothing applied', async () => {
    renderImport();
    await check();
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    const [url, body, init] = postSpy.mock.calls[0] as [string, unknown, RequestInit];
    const address = new URL(url, 'http://admin.test');
    expect(address.pathname).toBe('/api/v1/admin/import/seo_meta');
    expect(address.searchParams.get('dryRun')).toBe('true');
    expect(address.searchParams.get('fileName')).toBe('seo-meta.csv');
    expect(body).toBeInstanceOf(File);
    expect(new Headers(init.headers).get('Content-Type')).toBe('text/csv');
    expect(
      await screen.findByText(tr('seoMeta.checked', { count: 1183, refused: 2 })),
    ).toBeTruthy();
  });

  it('shows the counts by outcome, removed included', async () => {
    renderImport();
    await check();
    const counts = await screen.findByRole('group', { name: tr('seoMeta.counts') });
    for (const [outcome, value] of [
      ['created', 400],
      ['updated', 780],
      ['removed', 3],
      ['unchanged', 312],
      ['refused', 2],
    ] as const) {
      expect(within(counts).getByText(tr(`seoMeta.count.${outcome}`))).toBeTruthy();
      expect(within(counts).getByTestId(`seo-meta-count-${outcome}`).textContent).toBe(
        String(value),
      );
    }
  });

  it('words the refused rows by their code, ambiguous_language included', async () => {
    renderImport();
    await check();
    const rows = await screen.findByRole('table', { name: tr('report.rowErrors.title') });
    expect(within(rows).getByText(tr('rowError.code.not_found'))).toBeTruthy();
    expect(within(rows).getByText(tr('rowError.code.ambiguous_language'))).toBeTruthy();
    expect(within(rows).getByText('14')).toBeTruthy();
  });

  it('words the refused cells and the warnings, by row', async () => {
    renderImport();
    await check();
    const cells = await screen.findByRole('table', { name: tr('report.fieldErrors.title') });
    expect(within(cells).getByText('ogImageUrl')).toBeTruthy();
    expect(within(cells).getByText(tr('fieldError.unsafe_url'))).toBeTruthy();
    expect(
      screen.getByText(
        tr('report.warning.seoDisplayLength', {
          column: 'title',
          limit: 60,
          rows: 37,
          firstRows: '3, 8',
        }),
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(tr('report.warning.languageNotOffered', { language: 'de-DE', rows: 12 })),
    ).toBeTruthy();
    expect(screen.getByText(tr('report.warning.keyDiffers', { row: 40 }))).toBeTruthy();
  });

  it('applies the same file, then links to Recent imports on the SEO screen', async () => {
    renderImport();
    await check();
    await screen.findByRole('group', { name: tr('seoMeta.counts') });
    postSpy.mockResolvedValueOnce({ data: report({ dryRun: false, importId: IMPORT_ID }) });
    await userEvent.click(screen.getByRole('button', { name: tr('seoMeta.apply') }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(2));
    const [url, body] = postSpy.mock.calls[1] as [string, unknown];
    const address = new URL(url, 'http://admin.test');
    expect(address.pathname).toBe('/api/v1/admin/import/seo_meta');
    expect(address.searchParams.get('dryRun')).toBe('false');
    expect(body).toBe(postSpy.mock.calls[0]![1]);
    expect(
      await screen.findByText(tr('seoMeta.applied', { count: 1183, refused: 2 })),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: tr('seoMeta.undoLink') }).getAttribute('href')).toBe(
      '/seo#recent-imports',
    );
    expect(screen.queryByRole('button', { name: tr('seoMeta.apply') })).toBeNull();
  });

  it('says nothing changed, with no undo link, when the apply changed nothing', async () => {
    renderImport();
    await check();
    await screen.findByRole('group', { name: tr('seoMeta.counts') });
    postSpy.mockResolvedValueOnce({
      data: report({
        dryRun: false,
        imported: 0,
        importId: null,
        outcomes: { created: 0, updated: 0, removed: 0, unchanged: 5, refused: 0 },
        errors: [],
        fieldErrors: [],
        warnings: [],
      }),
    });
    await userEvent.click(screen.getByRole('button', { name: tr('seoMeta.apply') }));
    expect(await screen.findByText(tr('seoMeta.appliedNothing'))).toBeTruthy();
    expect(screen.queryByRole('link', { name: tr('seoMeta.undoLink') })).toBeNull();
  });

  it('discards a checked file without applying it', async () => {
    renderImport();
    await check();
    await screen.findByRole('group', { name: tr('seoMeta.counts') });
    await userEvent.click(screen.getByRole('button', { name: tr('seoMeta.cancel') }));
    expect(screen.queryByRole('group', { name: tr('seoMeta.counts') })).toBeNull();
    expect(postSpy).toHaveBeenCalledTimes(1);
  });

  it('says how many refusals the capped lists leave out', async () => {
    postSpy.mockResolvedValue({ data: report({ truncated: { errors: 1500, fieldErrors: 1200 } }) });
    renderImport();
    await check();
    expect(
      await screen.findByText(
        tr('products.truncated', { errors: 1500, fieldErrors: 1200, shown: 3 }),
      ),
    ).toBeTruthy();
  });

  it('words a file that is not UTF-8 as every import does', async () => {
    postSpy.mockRejectedValue(
      new ApiError(400, {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'x',
          details: [{ path: 'body', issue: 'row 7: not valid UTF-8', code: 'not_utf8', row: 7 }],
        },
      } as never),
    );
    renderImport();
    await check();
    expect(await screen.findByText(tr('error.notUtf8', { row: 7 }))).toBeTruthy();
  });

  it('keeps the checked file when the apply fails, with the reason beside Apply', async () => {
    renderImport();
    await check();
    await screen.findByRole('group', { name: tr('seoMeta.counts') });
    postSpy.mockRejectedValueOnce(new Error('network'));
    await userEvent.click(screen.getByRole('button', { name: tr('seoMeta.apply') }));
    expect(await screen.findByText(tr('error.import'))).toBeTruthy();
    expect(screen.getByRole('button', { name: tr('seoMeta.apply') })).toBeTruthy();
  });

  it('speaks Polish', async () => {
    renderImport('pl');
    await check('pl');
    expect(
      await screen.findByText(tr('seoMeta.checked', { count: 1183, refused: 2 }, plBundle)),
    ).toBeTruthy();
    expect(screen.getByText(tr('rowError.code.ambiguous_language', {}, plBundle))).toBeTruthy();
    expect(screen.getByText(tr('report.warning.keyDiffers', { row: 40 }, plBundle))).toBeTruthy();
    expect(screen.getByRole('button', { name: tr('seoMeta.apply', {}, plBundle) })).toBeTruthy();
  });

  it('has no axe violations with the review and after the apply', async () => {
    const { container } = renderImport();
    await check();
    await screen.findByRole('group', { name: tr('seoMeta.counts') });
    const rules = {
      runOnly: {
        type: 'tag' as const,
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
      },
      rules: { 'color-contrast': { enabled: false } },
    };
    const violations = (result: axe.AxeResults): string[] =>
      result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
    expect(violations(await axe.run(container, rules))).toEqual([]);
    postSpy.mockResolvedValueOnce({ data: report({ dryRun: false, importId: IMPORT_ID }) });
    await userEvent.click(screen.getByRole('button', { name: tr('seoMeta.apply') }));
    await screen.findByRole('link', { name: tr('seoMeta.undoLink') });
    expect(violations(await axe.run(container, rules))).toEqual([]);
  });
});
