// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };

/**
 * The shared check-then-apply import of the entities whose refused rows do not stop the run — URL
 * redirects (spec 213) and filter landing pages (spec 218). Spec 216 (FR-027, FR-045): the file is
 * sent as its own bytes, the `File` itself under `Content-Type: text/csv`, so the server's strict
 * UTF-8 decode sees what the file holds; a file that is not UTF-8 is refused `not_utf8` with its row,
 * and the screen words that refusal as every other import screen does.
 */

const postSpy = vi.fn();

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
  };
});

const { RowReportImport } = await import('./RowReportImport.js');
const { UrlRedirectsImport } = await import('./UrlRedirectsImport.js');

const bundles = { en: en as Record<string, string>, pl: pl as Record<string, string> };

function tr(key: string, values: Record<string, string | number> = {}, language: 'en' | 'pl' = 'en'): string {
  const raw = bundles[language][key];
  if (raw === undefined) throw new Error(`missing import_export key ${key}`);
  return raw.replace(/\{(\w+)\}/g, (_m, name: string) => String(values[name] ?? `{${name}}`));
}

const REPORT = {
  imported: 2,
  dryRun: true,
  summary: { created: 1, updated: 1, unchanged: 0, deleted: 0, skipped: 0, refused: 0 },
  rows: [],
};

const SCREENS: ReadonlyArray<{ entity: string; element: () => ReactNode }> = [
  { entity: 'url-redirects', element: () => <UrlRedirectsImport /> },
  {
    entity: 'filter-landing-pages',
    element: () => (
      <RowReportImport entity="filter-landing-pages" messages="filterLandingPages" counts={['created', 'updated', 'unchanged', 'refused']} />
    ),
  },
];

function renderScreen(element: () => ReactNode, language: 'en' | 'pl' = 'en'): void {
  render(
    <MemoryRouter>
      <TranslationProvider language={language} initialBundle={{ import_export: bundles[language] }}>
        {element()}
      </TranslationProvider>
    </MemoryRouter>,
  );
}

/** A Windows-1250 file: `ł` is the single byte 0xB3, which is not UTF-8. */
const file = (): File => new File([new Uint8Array([0x6b, 0x65, 0x79, 0x0a, 0xb3, 0x0a])], 'pages.csv', { type: 'text/csv' });

async function pick(picked: File, language: 'en' | 'pl' = 'en'): Promise<void> {
  await userEvent.upload(screen.getByLabelText(tr('urlRedirects.checkFile', {}, language)) as HTMLInputElement, picked);
}

beforeEach(() => {
  postSpy.mockReset();
  postSpy.mockResolvedValue({ data: REPORT });
});
afterEach(() => cleanup());

describe.each(SCREENS)('the $entity import', ({ entity, element }) => {
  it('sends the picked File itself as text/csv, for the check and for the apply', async () => {
    renderScreen(element);
    const picked = file();
    await pick(picked);
    await screen.findByRole('button', { name: tr('urlRedirects.apply') });
    postSpy.mockResolvedValueOnce({ data: { ...REPORT, dryRun: false } });
    await userEvent.click(screen.getByRole('button', { name: tr('urlRedirects.apply') }));
    await screen.findByTestId(`${entity}-count-created`);

    expect(postSpy).toHaveBeenCalledTimes(2);
    const [check, apply] = postSpy.mock.calls as [
      [string, unknown, { headers?: Record<string, string> }],
      [string, unknown, { headers?: Record<string, string> }],
    ];
    expect(check[0]).toMatch(new RegExp(`^/api/v1/admin/import/${entity}\\?`));
    expect(check[0]).toContain('dryRun=true');
    expect(check[0]).toContain('fileName=pages.csv');
    expect(apply[0]).not.toContain('dryRun');
    // The same File object both times: never its text, which would have decoded the bytes already.
    expect(check[1]).toBe(picked);
    expect(apply[1]).toBe(picked);
    for (const [, , options] of [check, apply]) expect(options.headers?.['Content-Type']).toBe('text/csv');
  });

  it.each(['en', 'pl'] as const)('counts what will happen after the check, and what happened once applied (%s, issue #3363)', async (language) => {
    const label = async () => (await screen.findByTestId(`${entity}-count-created`)).previousElementSibling?.textContent;
    renderScreen(element, language);
    await pick(file(), language);
    expect(await label()).toBe(tr('urlRedirects.count.created', {}, language));
    postSpy.mockResolvedValueOnce({ data: { ...REPORT, dryRun: false } });
    await userEvent.click(screen.getByRole('button', { name: tr('urlRedirects.apply', {}, language) }));
    await screen.findByText(tr('urlRedirects.countApplied.created', {}, language));
    expect(await label()).toBe(tr('urlRedirects.countApplied.created', {}, language));
  });

  it.each(['en', 'pl'] as const)('says which row is not UTF-8 and to save it as CSV UTF-8 (%s)', async (language) => {
    postSpy.mockRejectedValue(
      new ApiError(400, {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'x',
          details: [{ path: 'body', issue: 'row 2: not valid UTF-8', code: 'not_utf8', row: 2 }],
        },
      } as never),
    );
    renderScreen(element, language);
    await pick(file(), language);
    const sentence = tr('error.notUtf8', { row: 2 }, language);
    expect(sentence).toContain('CSV UTF-8');
    expect(await screen.findByText(sentence)).toBeTruthy();
    expect(screen.queryByRole('button', { name: tr('urlRedirects.apply', {}, language) })).toBeNull();
  });

  it('offers no apply when the check found nothing to change (issue #3180)', async () => {
    postSpy.mockResolvedValue({ data: { ...REPORT, imported: 0, summary: { created: 0, updated: 0, unchanged: 2, deleted: 0, skipped: 0, refused: 1 } } });
    renderScreen(element);
    await pick(file());
    expect((await screen.findByRole('button', { name: tr('urlRedirects.apply') })).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText(tr('urlRedirects.review.nothing'))).toBeTruthy();
    expect(screen.getByRole('button', { name: tr('urlRedirects.cancel') }).hasAttribute('disabled')).toBe(false);
  });

  /** Issue #3130 — every refusal of a whole file is worded by the screen, never by the server's English. */
  it.each([
    ['an empty file', { path: 'body', issue: 'x', code: 'empty_file' }, 'error.emptyFile', {}],
    ['too many rows', { path: 'rows', issue: 'x', code: 'too_many_rows', rows: 7, max: 5 }, 'error.tooManyRows', { rows: 7, max: 5 }],
    ['a missing column', { path: 'header', issue: 'x', code: 'missing_column', column: 'source' }, 'error.header.missing_column', { columns: 'source' }],
    ['an unknown column', { path: 'regex', issue: 'x', code: 'unknown_column', column: 'regex' }, 'error.header.unknown_column', { columns: 'regex' }],
    ['a repeated column without a name', { path: 'header', issue: 'x', code: 'duplicate_column', column: '' }, 'error.header.duplicate_column', { columns: '(bez nazwy)' }],
    ['the verified column', { path: 'verified', issue: 'x', code: 'verified_not_accepted' }, 'error.verifiedNotAccepted', {}],
  ] as const)('words %s in Polish', async (_name, detail, key, values) => {
    const server = 'The server says it in English.';
    postSpy.mockRejectedValue(new ApiError(400, { error: { code: 'VALIDATION_FAILED', message: server, details: [detail] } } as never));
    renderScreen(element, 'pl');
    await pick(file(), 'pl');
    expect((await screen.findByRole('alert')).textContent).toContain(tr(key, values, 'pl'));
    expect(document.body.textContent).not.toContain(server);
  });
});
