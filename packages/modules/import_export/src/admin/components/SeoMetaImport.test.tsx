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
 * checked first (`POST /api/v1/admin/import/seo-meta?dryRun=true`, the file's bytes as `text/csv`),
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

/** The form of a plural group `key.<category>` the language's rules pick for `count`. */
function trPlural(
  key: string,
  count: number,
  values: Record<string, string | number> = {},
  language: 'en' | 'pl' = 'en',
): string {
  const category = new Intl.PluralRules(language).select(count);
  return tr(`${key}.${category}`, { count, ...values }, language === 'pl' ? plBundle : enBundle);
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
    expect(address.pathname).toBe('/api/v1/admin/import/seo-meta');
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
    // The sheet leaves a refused row out and applies the rest: not "rows that stopped the import".
    const rows = await screen.findByRole('table', { name: tr('seoMeta.rowErrors.title.check') });
    expect(within(rows).getByText(tr('rowError.code.not_found'))).toBeTruthy();
    expect(within(rows).getByText(tr('rowError.code.ambiguous_language'))).toBeTruthy();
    expect(within(rows).getByText('14')).toBeTruthy();
  });

  it('words the refused cells and the warnings, by row', async () => {
    renderImport();
    await check();
    const cells = await screen.findByRole('table', { name: tr('seoMeta.fieldErrors.title.check') });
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
      screen.getByText(trPlural('report.warning.languageNotOffered', 12, { language: 'de-DE', rows: 12 })),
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
    expect(address.pathname).toBe('/api/v1/admin/import/seo-meta');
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

  it('says what was done after the apply: past-tense counts and titles, the undo link right after the status', async () => {
    renderImport();
    await check();
    await screen.findByRole('group', { name: tr('seoMeta.counts') });
    postSpy.mockResolvedValueOnce({ data: report({ dryRun: false, importId: IMPORT_ID }) });
    await userEvent.click(screen.getByRole('button', { name: tr('seoMeta.apply') }));
    const link = await screen.findByRole('link', { name: tr('seoMeta.undoLink') });
    const counts = screen.getByRole('group', { name: tr('seoMeta.counts') });
    for (const outcome of ['created', 'updated', 'removed'] as const) {
      expect(within(counts).getByText(tr(`seoMeta.countApplied.${outcome}`))).toBeTruthy();
      expect(within(counts).queryByText(tr(`seoMeta.count.${outcome}`))).toBeNull();
    }
    expect(screen.getByRole('table', { name: tr('seoMeta.rowErrors.title.applied') })).toBeTruthy();
    expect(screen.getByRole('table', { name: tr('seoMeta.fieldErrors.title.applied') })).toBeTruthy();
    const statusLine = screen.getByTestId('seo-meta-import-status');
    expect(statusLine.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(link.compareDocumentPosition(counts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps focus on Apply while it runs, then moves it to the result heading (audit B1)', async () => {
    renderImport();
    await check();
    await screen.findByRole('group', { name: tr('seoMeta.counts') });
    let release: (value: unknown) => void = () => undefined;
    postSpy.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const apply = screen.getByRole('button', { name: tr('seoMeta.apply') });
    await userEvent.click(apply);
    // Busy, but neither `disabled` nor dropped: focus stays where the operator is.
    await waitFor(() => expect(apply.getAttribute('aria-disabled')).toBe('true'));
    expect(apply.hasAttribute('disabled')).toBe(false);
    expect(document.activeElement).toBe(apply);
    // A second press while it runs sends nothing.
    await userEvent.click(apply);
    expect(postSpy).toHaveBeenCalledTimes(2);
    release({ data: report({ dryRun: false, importId: IMPORT_ID }) });
    const heading = await screen.findByRole('heading', { name: tr('seoMeta.result.title') });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(heading.getAttribute('tabindex')).toBe('-1');
  });

  it('moves focus back to the file control after Discard, never to the page (audit B1)', async () => {
    renderImport();
    await check();
    await screen.findByRole('group', { name: tr('seoMeta.counts') });
    await userEvent.click(screen.getByRole('button', { name: tr('seoMeta.cancel') }));
    expect(document.activeElement).toBe(screen.getByLabelText(tr('seoMeta.checkFile')));
  });

  it('keeps the file control enabled while the file is checked, and ignores a second pick', async () => {
    let release: (value: unknown) => void = () => undefined;
    postSpy.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    renderImport();
    await check();
    const input = screen.getByLabelText(tr('seoMeta.checking')) as HTMLInputElement;
    expect(input.disabled).toBe(false);
    expect(input.getAttribute('aria-disabled')).toBe('true');
    await userEvent.upload(input, csv());
    expect(postSpy).toHaveBeenCalledTimes(1);
    release({ data: report() });
    await screen.findByRole('group', { name: tr('seoMeta.counts') });
  });

  it('cuts a file name longer than 255 characters before sending it', async () => {
    renderImport();
    const long = `${'é'.repeat(300)}.csv`;
    await userEvent.upload(
      screen.getByLabelText(tr('seoMeta.checkFile')) as HTMLInputElement,
      new File(['entity_type,language\n'], long, { type: 'text/csv' }),
    );
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    const address = new URL(postSpy.mock.calls[0]![0] as string, 'http://admin.test');
    expect(address.searchParams.get('fileName')).toBe('é'.repeat(255));
  });

  /** The `fileName` the check was sent with, or `null` when it was sent without one. */
  const sentFileName = (): string | null =>
    new URL(postSpy.mock.calls[0]![0] as string, 'http://admin.test').searchParams.get('fileName');

  it('cuts a name of astral characters to 255 UTF-16 units without splitting a surrogate pair', async () => {
    renderImport();
    await userEvent.upload(
      screen.getByLabelText(tr('seoMeta.checkFile')) as HTMLInputElement,
      new File(['entity_type,language\n'], '😀'.repeat(200), { type: 'text/csv' }),
    );
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    const sent = sentFileName()!;
    // 127 emoji are 254 units; a 128th would make 256, and half of one is not a character.
    expect(sent).toBe('😀'.repeat(127));
    expect(sent.length).toBeLessThanOrEqual(255);
    // No lone half of a surrogate pair.
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(sent)).toBe(false);
  });

  it('trims the name as the server does, and sends none when nothing is left', async () => {
    renderImport();
    await userEvent.upload(
      screen.getByLabelText(tr('seoMeta.checkFile')) as HTMLInputElement,
      new File(['entity_type,language\n'], `  ${'a'.repeat(260)}  `, { type: 'text/csv' }),
    );
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    // Trimmed before it is measured: 255 of the name's own characters, no leading space.
    expect(sentFileName()).toBe('a'.repeat(255));
    cleanup();
    postSpy.mockClear();
    renderImport();
    await userEvent.upload(
      screen.getByLabelText(tr('seoMeta.checkFile')) as HTMLInputElement,
      new File(['entity_type,language\n'], '   ', { type: 'text/csv' }),
    );
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    expect(sentFileName()).toBeNull();
    expect(postSpy.mock.calls[0]![0]).toContain('dryRun=true');
  });

  it('words a refused header by its columns (unknown, missing, named twice)', async () => {
    postSpy.mockRejectedValue(
      new ApiError(400, {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'x',
          details: [
            { path: 'header', issue: 'unknown column', code: 'unknown_column', column: 'metaTitle' },
            { path: 'header', issue: 'unknown column', code: 'unknown_column', column: 'h1' },
            { path: 'header', issue: 'missing column', code: 'missing_column', column: 'language' },
            { path: 'header', issue: 'duplicate column', code: 'duplicate_column', column: 'title' },
          ],
        },
      } as never),
    );
    renderImport();
    await check();
    const expected = [
      tr('error.header.lead'),
      tr('error.header.unknown_column', { columns: 'metaTitle, h1' }),
      tr('error.header.missing_column', { columns: 'language' }),
      tr('error.header.duplicate_column', { columns: 'title' }),
    ].join(' ');
    expect(await screen.findByText(expected)).toBeTruthy();
  });

  it('words a refused robots cell and a refused canonical cell (spec 220 columns)', async () => {
    postSpy.mockResolvedValue({
      data: report({
        fieldErrors: [
          { rowNumber: 3, column: 'robots', code: 'invalid_robots' },
          { rowNumber: 4, column: 'canonical', code: 'canonical_target_missing' },
        ],
      }),
    });
    renderImport();
    await check();
    const cells = await screen.findByRole('table', { name: tr('seoMeta.fieldErrors.title.check') });
    expect(within(cells).getByText(tr('fieldError.invalid_robots'))).toBeTruthy();
    expect(within(cells).getByText(tr('fieldError.canonical_target_missing'))).toBeTruthy();
    expect(within(cells).queryByText('invalid_robots')).toBeNull();
    expect(within(cells).queryByText('canonical_target_missing')).toBeNull();
  });

  it('words the row with neither id nor key', async () => {
    postSpy.mockResolvedValue({
      data: report({ errors: [{ rowNumber: 9, reason: 'missing_identity', code: 'missing_identity' }] }),
    });
    renderImport();
    await check();
    expect(await screen.findByText(tr('rowError.code.missing_identity'))).toBeTruthy();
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

  it('gives Apply and Discard a touch-sized hit area', async () => {
    renderImport();
    await check();
    await screen.findByRole('group', { name: tr('seoMeta.counts') });
    for (const key of ['seoMeta.apply', 'seoMeta.cancel']) {
      expect(screen.getByRole('button', { name: tr(key) }).className).toContain('max-lg:min-h-11');
    }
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

  it('names the checked file in the review heading (code review, round 3)', async () => {
    renderImport();
    await check();
    expect(
      await screen.findByRole('heading', { name: tr('seoMeta.review.title', { file: 'seo-meta.csv' }) }),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: /seo-meta\.csv/ })).toBeTruthy();
  });

  it('names the file the report belongs to when another is dropped while the check runs', async () => {
    let release: (value: unknown) => void = () => undefined;
    postSpy.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    renderImport();
    await check();
    // A second file while the first is checked is ignored: the report and its heading stay the first's.
    await userEvent.upload(
      screen.getByLabelText(tr('seoMeta.checking')) as HTMLInputElement,
      new File(['entity_type,language\n'], 'other.csv', { type: 'text/csv' }),
    );
    release({ data: report() });
    expect(
      await screen.findByRole('heading', { name: tr('seoMeta.review.title', { file: 'seo-meta.csv' }) }),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: /seo-meta\.csv/ })).toBeTruthy();
    expect(screen.queryByText(/other\.csv/)).toBeNull();
  });

  it('replaces the report when another file is chosen while one is shown', async () => {
    renderImport();
    await check();
    await screen.findByRole('heading', { name: tr('seoMeta.review.title', { file: 'seo-meta.csv' }) });
    postSpy.mockResolvedValueOnce({
      data: report({ outcomes: { created: 9, updated: 0, removed: 0, unchanged: 0, refused: 0 }, errors: [], fieldErrors: [], warnings: [] }),
    });
    await userEvent.upload(
      screen.getByLabelText(tr('seoMeta.checkFile')) as HTMLInputElement,
      new File(['entity_type,language\n'], 'second.csv', { type: 'text/csv' }),
    );
    expect(
      await screen.findByRole('heading', { name: tr('seoMeta.review.title', { file: 'second.csv' }) }),
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { name: tr('seoMeta.review.title', { file: 'seo-meta.csv' }) })).toBeNull();
    expect(screen.getByRole('heading', { name: /second\.csv/ })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /seo-meta\.csv/ })).toBeNull();
    expect(screen.getByTestId('seo-meta-count-created').textContent).toBe('9');
    expect(screen.queryByRole('table', { name: tr('seoMeta.rowErrors.title.check') })).toBeNull();
  });

  it('clears the earlier report when a later check fails', async () => {
    renderImport();
    await check();
    await screen.findByRole('group', { name: tr('seoMeta.counts') });
    postSpy.mockRejectedValueOnce(new Error('network'));
    await userEvent.upload(
      screen.getByLabelText(tr('seoMeta.checkFile')) as HTMLInputElement,
      new File(['x'], 'broken.csv', { type: 'text/csv' }),
    );
    expect(await screen.findByText(tr('error.import'))).toBeTruthy();
    expect(screen.queryByRole('group', { name: tr('seoMeta.counts') })).toBeNull();
    expect(screen.queryByRole('button', { name: tr('seoMeta.apply') })).toBeNull();
    expect(screen.getByTestId('seo-meta-import-status').textContent).toBe('');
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
    expect(
      screen.getByText(trPlural('report.warning.languageNotOffered', 12, { language: 'de-DE', rows: 12 }, 'pl')),
    ).toBeTruthy();
    expect(screen.getByRole('table', { name: tr('seoMeta.fieldErrors.title.check', {}, plBundle) })).toBeTruthy();
    expect(tr('seoMeta.fieldErrors.title.check', {}, plBundle)).not.toMatch(/zapisan/);
    expect(screen.getByRole('button', { name: tr('seoMeta.apply', {}, plBundle) })).toBeTruthy();
    expect(screen.getByRole('button', { name: tr('seoMeta.cancel', {}, plBundle) }).textContent).toBe('Porzuć sprawdzenie');
  });

  // Code review, round 3: from five rows on Polish takes a singular verb and a genitive plural
  // ("5 wierszy jest … widocznych"); a fraction (the `other` form) a singular verb and a neuter
  // singular participle ("1,5 wiersza jest … widoczne").
  it('agrees the Polish forms of the language warning with each count', () => {
    expect(trPlural('report.warning.languageNotOffered', 1, { language: 'de-DE', rows: 1 }, 'pl')).toMatch(
      /1 wiersz jest importowany, ale nie jest jeszcze widoczny/,
    );
    expect(trPlural('report.warning.languageNotOffered', 3, { language: 'de-DE', rows: 3 }, 'pl')).toMatch(
      /3 wiersze są importowane, ale nie są jeszcze widoczne/,
    );
    expect(trPlural('report.warning.languageNotOffered', 12, { language: 'de-DE', rows: 12 }, 'pl')).toMatch(
      /12 wierszy jest importowanych, ale nie jest jeszcze widocznych/,
    );
    expect(trPlural('report.warning.languageNotOffered', 1.5, { language: 'de-DE', rows: 1.5 }, 'pl')).toMatch(
      /1\.5 wiersza jest importowane, ale nie jest jeszcze widoczne /,
    );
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
