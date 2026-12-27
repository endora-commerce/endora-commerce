// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import axe from 'axe-core';
import type {
  AdminModulePresenceResponse,
  SeoMetaImport,
  SeoMetaImportRevertResult,
} from '@endora-commerce/contracts';
import {
  ApiError,
  AuthProvider,
  ModulePresenceProvider,
  type AdminMe,
} from '@endora-commerce/admin-kit/lib';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };

/**
 * `specs/216-seo-metadata-import-export/` T094 (US5; FR-030 – FR-032; `contracts/admin-api.md`
 * §2, §3) — the SEO screen's **Recent imports** section: the 20 most recent SEO metadata sheet
 * imports in an admin-kit table (time, file, who, counts, status), an **Undo import** that asks
 * through the kit dialog with the counts it is about to undo, the conflicts listed after the undo,
 * the backend's `409 SEO_META_IMPORT_NOT_REVERTIBLE` sentence, and an import whose undo restored
 * nothing keeping its button (FR-031). Empty, loading, error and read-only states; axe clean.
 *
 * Route shapes are the code's: `GET /api/v1/admin/seo/meta-imports` answers
 * `seoMetaImportListResponseSchema`, `POST /api/v1/admin/seo/meta-imports/:id/revert` answers
 * `seoMetaImportRevertResponseSchema`; both are gated by `catalog:write`.
 */

const LIST = '/api/v1/admin/seo/meta-imports';
const IMPORT_A = '00000000-0000-4000-8000-0000000216a1';
const IMPORT_B = '00000000-0000-4000-8000-0000000216a2';
const IMPORT_C = '00000000-0000-4000-8000-0000000216a3';
const CATEGORY = '00000000-0000-4000-8000-0000000216c1';
const PAGE = '00000000-0000-4000-8000-0000000216d1';

const enBundle = en as Record<string, string>;
const plBundle = pl as Record<string, string>;

function tr(
  key: string,
  values: Record<string, string | number> = {},
  bundle: Record<string, string> = enBundle,
): string {
  const raw = bundle[key];
  if (raw === undefined) throw new Error(`missing seo key ${key}`);
  return raw.replace(/\{(\w+)\}/g, (_m, name: string) => String(values[name] ?? `{${name}}`));
}

function importOf(overrides: Partial<SeoMetaImport> & Pick<SeoMetaImport, 'id'>): SeoMetaImport {
  return {
    createdAt: '2026-12-23T08:00:00.000Z',
    fileName: 'seo-meta.csv',
    importedByAdminUserId: '00000000-0000-4000-8000-00000000ad01',
    importedByName: 'Ada Min',
    counts: { created: 400, updated: 780, removed: 3, unchanged: 312, refused: 2 },
    revertible: true,
    undoStatus: 'none',
    revertedAt: null,
    ...overrides,
  };
}

const IMPORTS: SeoMetaImport[] = [
  importOf({ id: IMPORT_A, fileName: 'wrong-tab.csv' }),
  importOf({
    id: IMPORT_B,
    fileName: 'undone.csv',
    createdAt: '2026-12-22T08:00:00.000Z',
    importedByName: null,
    counts: { created: 2, updated: 0, removed: 0, unchanged: 0, refused: 0 },
    revertible: false,
    undoStatus: 'reverted',
    revertedAt: '2026-12-22T09:00:00.000Z',
  }),
  importOf({
    id: IMPORT_C,
    fileName: null,
    createdAt: '2026-12-21T08:00:00.000Z',
    counts: { created: 0, updated: 5, removed: 1, unchanged: 0, refused: 0 },
    revertible: false,
    undoStatus: 'partially_reverted',
    revertedAt: '2026-12-21T09:00:00.000Z',
  }),
];

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; url: string }>,
  list: (): Promise<unknown> => Promise.resolve({ data: [] }),
  revert: (): Promise<unknown> => Promise.resolve({ data: null }),
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (url: string) => {
        state.calls.push({ method: 'GET', url });
        return state.list();
      },
      post: (url: string) => {
        state.calls.push({ method: 'POST', url });
        return state.revert();
      },
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { RecentImports } = await import('./RecentImports.js');

function session(permissions: readonly string[]): AdminMe {
  return {
    adminUser: {
      id: '00000000-0000-4000-8000-00000000ad01',
      email: 'admin@test.com',
      firstName: 'Ada',
      lastName: 'Min',
      adminRoleId: '00000000-0000-4000-8000-00000000ad02',
      twoFactorEnabled: false,
      status: 'active',
      preferredLanguage: 'en',
    },
    role: {
      id: '00000000-0000-4000-8000-00000000ad02',
      code: 'test_role',
      name: 'Admin',
      permissions: [...permissions],
    },
    permissions: [...permissions],
  };
}

function presence(
  present: readonly string[],
  absent: readonly string[] = [],
): AdminModulePresenceResponse {
  const row = (id: string, on: boolean) => ({
    id,
    present: on,
    platformState: on ? ('installed' as const) : ('disabled' as const),
    activated: on,
    deactivatable: true,
    nonDeactivatableReason: null,
  });
  return {
    modules: [...present.map((id) => row(id, true)), ...absent.map((id) => row(id, false))],
    degraded: false,
  };
}

interface RenderOptions {
  readonly permissions?: readonly string[];
  readonly language?: 'en' | 'pl';
  readonly present?: readonly string[];
  readonly absent?: readonly string[];
  readonly url?: string;
}

/** Whether `matchMedia` answers a phone (`ResponsiveTable` then draws cards). */
let mobile = false;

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

function renderSection(options: RenderOptions = {}): ReturnType<typeof render> {
  const language = options.language ?? 'en';
  const ui: ReactNode = (
    <MemoryRouter initialEntries={[options.url ?? '/seo']}>
      <TranslationProvider
        language={language}
        initialBundle={{ seo: language === 'pl' ? plBundle : enBundle }}
      >
        <AuthProvider initial={session(options.permissions ?? ['catalog:read', 'catalog:write'])}>
          <ModulePresenceProvider
            initial={presence(options.present ?? ['seo', 'import_export'], options.absent)}
          >
            <RecentImports />
          </ModulePresenceProvider>
        </AuthProvider>
      </TranslationProvider>
    </MemoryRouter>
  );
  return render(ui);
}

const rowOf = async (text: string): Promise<HTMLElement> =>
  (await screen.findByText(text)).closest('tr') as HTMLElement;
const undoButtonIn = (row: HTMLElement): HTMLElement =>
  within(row).getByRole('button', { name: new RegExp(tr('recentImports.undo')) });
const dialog = (): HTMLElement => screen.getByRole('dialog');

function apiError(status: number, code: string, message: string): ApiError {
  return new ApiError(status, { error: { code, message } } as never);
}

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: query.includes('min-width') ? !mobile : mobile,
      media: query,
      onchange: null,
      addListener: (): void => undefined,
      removeListener: (): void => undefined,
      addEventListener: (): void => undefined,
      removeEventListener: (): void => undefined,
      dispatchEvent: (): boolean => false,
    }),
  });
  mobile = false;
  state.calls.length = 0;
  state.list = () => Promise.resolve({ data: IMPORTS });
  state.revert = () => Promise.resolve({ data: null });
});

afterEach(() => cleanup());

describe('RecentImports — the list (FR-030)', () => {
  it('lists the most recent imports with time, file, who, counts and status', async () => {
    renderSection();
    const row = await rowOf('wrong-tab.csv');
    expect(state.calls).toContainEqual({ method: 'GET', url: LIST });
    expect(screen.getByRole('heading', { name: tr('recentImports.title') })).toBeTruthy();
    expect(within(row).getByTestId('seo-import-created').textContent).toBe('400');
    expect(within(row).getByTestId('seo-import-updated').textContent).toBe('780');
    expect(within(row).getByTestId('seo-import-removed').textContent).toBe('3');
    expect(within(row).getByTestId('seo-import-time').textContent).not.toBe('');
    expect(within(row).getByText('Ada Min')).toBeTruthy();
    expect(within(row).getByText(tr('recentImports.status.revertible'))).toBeTruthy();
    for (const header of [
      'column.time',
      'column.file',
      'column.importedBy',
      'column.created',
      'column.updated',
      'column.removed',
      'column.status',
    ]) {
      expect(
        screen.getByRole('columnheader', { name: tr(`recentImports.${header}`) }),
      ).toBeTruthy();
    }
  });

  it('says an import was undone or partly undone instead of offering the undo', async () => {
    renderSection();
    const undone = await rowOf('undone.csv');
    expect(within(undone).getByText(tr('recentImports.status.reverted'))).toBeTruthy();
    expect(within(undone).queryByRole('button')).toBeNull();
    const partly = await rowOf(tr('recentImports.noFileName'));
    expect(within(partly).getByText(tr('recentImports.status.partiallyReverted'))).toBeTruthy();
    expect(within(partly).queryByRole('button')).toBeNull();
  });

  it('says when an import can no longer be undone though it was never undone', async () => {
    state.list = () =>
      Promise.resolve({
        data: [importOf({ id: IMPORT_A, fileName: 'old.csv', revertible: false })],
      });
    renderSection();
    const row = await rowOf('old.csv');
    expect(within(row).getByText(tr('recentImports.status.notRevertible'))).toBeTruthy();
    expect(within(row).queryByRole('button')).toBeNull();
  });
});

describe('RecentImports — undo (FR-031)', () => {
  it('asks with the counts it is about to undo, then posts the revert and says what it restored', async () => {
    const result: SeoMetaImportRevertResult = {
      reverted: 1183,
      conflictCount: 0,
      conflicts: [],
      undoStatus: 'reverted',
    };
    state.revert = () => Promise.resolve({ data: result });
    renderSection();
    const row = await rowOf('wrong-tab.csv');
    fireEvent.click(undoButtonIn(row));
    const question = within(dialog());
    expect(
      question.getByText(tr('recentImports.confirm.message', { file: 'wrong-tab.csv' })),
    ).toBeTruthy();
    expect(question.getByText(trPlural('recentImports.confirm.created', 400))).toBeTruthy();
    expect(question.getByText(trPlural('recentImports.confirm.updated', 780))).toBeTruthy();
    expect(question.getByText(trPlural('recentImports.confirm.removed', 3))).toBeTruthy();
    expect(state.calls.filter((c) => c.method === 'POST')).toEqual([]);

    state.list = () =>
      Promise.resolve({
        data: [
          {
            ...IMPORTS[0]!,
            revertible: false,
            undoStatus: 'reverted',
            revertedAt: '2026-12-23T10:00:00.000Z',
          },
          ...IMPORTS.slice(1),
        ],
      });
    fireEvent.click(question.getByRole('button', { name: tr('recentImports.confirm.action') }));
    await waitFor(() =>
      expect(state.calls).toContainEqual({ method: 'POST', url: `${LIST}/${IMPORT_A}/revert` }),
    );
    expect(
      await screen.findByText(tr('recentImports.result.reverted', { count: 1183 })),
    ).toBeTruthy();
    await waitFor(() =>
      expect(state.calls.filter((c) => c.method === 'GET' && c.url === LIST)).toHaveLength(2),
    );
    const after = await rowOf('wrong-tab.csv');
    await waitFor(() =>
      expect(within(after).getByText(tr('recentImports.status.reverted'))).toBeTruthy(),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('lists the conflicts after the undo, each opening the SEO editor on its page, and counts the rest', async () => {
    const result: SeoMetaImportRevertResult = {
      reverted: 1180,
      conflictCount: 3,
      conflicts: [
        {
          entityType: 'category',
          entityId: CATEGORY,
          language: 'pl-PL',
          reason: 'changed_since_operation',
          // The sheet's own `key` column: the category's URL key, or `null` once the page is gone.
          key: 'narzedzia',
        },
        { entityType: 'cms_page', entityId: PAGE, key: null, language: 'en-US', reason: 'missing' },
      ],
      undoStatus: 'partially_reverted',
    };
    state.revert = () => Promise.resolve({ data: result });
    renderSection();
    fireEvent.click(undoButtonIn(await rowOf('wrong-tab.csv')));
    fireEvent.click(
      within(dialog()).getByRole('button', { name: tr('recentImports.confirm.action') }),
    );
    expect(
      await screen.findByText(
        tr('recentImports.result.partiallyReverted', { count: 1180, conflicts: 3 }),
      ),
    ).toBeTruthy();
    const list = screen.getByRole('list', { name: tr('recentImports.conflicts.label') });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(
      within(items[0]!).getByText(tr('recentImports.conflicts.reason.changed_since_operation')),
    ).toBeTruthy();
    expect(within(items[0]!).getByText('pl-PL')).toBeTruthy();
    expect(within(items[0]!).getByRole('link').getAttribute('href')).toBe(
      `/seo?entityType=category&entityId=${CATEGORY}&language=pl-PL`,
    );
    // With a key, the key is the link's text; without one, the type and the id are.
    expect(within(items[0]!).getByRole('link').textContent).toBe('narzedzia');
    expect(within(items[1]!).getByRole('link').textContent).toBe(
      `${tr('entityType.cms_page')} ${PAGE}`,
    );
    expect(within(items[1]!).getByText(tr('recentImports.conflicts.reason.missing'))).toBeTruthy();
    expect(within(items[1]!).getByRole('link').getAttribute('href')).toBe(
      `/seo?entityType=cms_page&entityId=${PAGE}&language=en-US`,
    );
    expect(screen.getByText(tr('recentImports.conflicts.more', { count: 1 }))).toBeTruthy();
  });

  it('names a conflict by its type and id when its page is gone (key null) or has no key', async () => {
    const result: SeoMetaImportRevertResult = {
      reverted: 0,
      conflictCount: 2,
      conflicts: [
        { entityType: 'category', entityId: CATEGORY, key: null, language: 'pl-PL', reason: 'missing' },
        { entityType: 'cms_page', entityId: PAGE, key: '', language: 'en-US', reason: 'missing' },
      ],
      undoStatus: 'none',
    };
    state.revert = () => Promise.resolve({ data: result });
    renderSection();
    fireEvent.click(undoButtonIn(await rowOf('wrong-tab.csv')));
    fireEvent.click(
      within(dialog()).getByRole('button', { name: tr('recentImports.confirm.action') }),
    );
    const list = await screen.findByRole('list', { name: tr('recentImports.conflicts.label') });
    const links = within(list).getAllByRole('link');
    expect(links[0]!.textContent).toBe(`${tr('entityType.category')} ${CATEGORY}`);
    expect(links[1]!.textContent).toBe(`${tr('entityType.cms_page')} ${PAGE}`);
  });

  it('takes the button away once an undo met only deleted pages, and says so', async () => {
    // Spec 216 FR-031: a deleted page never comes back, so such an undo is final — `partially_reverted`
    // with nothing restored, never `none`.
    const result: SeoMetaImportRevertResult = {
      reverted: 0,
      conflictCount: 1,
      conflicts: [{ entityType: 'category', entityId: CATEGORY, key: null, language: 'pl-PL', reason: 'missing' }],
      undoStatus: 'partially_reverted',
    };
    state.revert = () => Promise.resolve({ data: result });
    renderSection();
    fireEvent.click(undoButtonIn(await rowOf('wrong-tab.csv')));
    state.list = () =>
      Promise.resolve({
        data: [
          { ...IMPORTS[0]!, revertible: false, undoStatus: 'partially_reverted', revertedAt: '2026-12-23T10:00:00.000Z' },
          ...IMPORTS.slice(1),
        ],
      });
    fireEvent.click(
      within(dialog()).getByRole('button', { name: tr('recentImports.confirm.action') }),
    );
    expect(
      await screen.findByText(tr('recentImports.result.partiallyReverted', { count: 0, conflicts: 1 })),
    ).toBeTruthy();
    expect(tr('recentImports.result.partiallyReverted', { count: 0, conflicts: 1 })).toMatch(/deleted/);
    await waitFor(() =>
      expect(state.calls.filter((c) => c.method === 'GET' && c.url === LIST)).toHaveLength(2),
    );
    const row = await rowOf('wrong-tab.csv');
    await waitFor(() =>
      expect(within(row).getByText(tr('recentImports.status.partiallyReverted'))).toBeTruthy(),
    );
    expect(within(row).queryByRole('button', { name: new RegExp(tr('recentImports.undo')) })).toBeNull();
    expect(screen.getByText(tr('recentImports.conflicts.reason.missing'))).toBeTruthy();
  });

  it('keeps the button for an import whose undo restored nothing, and says so', async () => {
    const result: SeoMetaImportRevertResult = {
      reverted: 0,
      conflictCount: 1,
      conflicts: [
        {
          entityType: 'category',
          entityId: CATEGORY,
          key: null,
          language: 'pl-PL',
          reason: 'changed_since_operation',
        },
      ],
      undoStatus: 'none',
    };
    state.revert = () => Promise.resolve({ data: result });
    renderSection();
    fireEvent.click(undoButtonIn(await rowOf('wrong-tab.csv')));
    fireEvent.click(
      within(dialog()).getByRole('button', { name: tr('recentImports.confirm.action') }),
    );
    expect(await screen.findByText(tr('recentImports.result.nothingRestored'))).toBeTruthy();
    // The list read again answers the import as it stands: still revertible, still `none`.
    await waitFor(() =>
      expect(state.calls.filter((c) => c.method === 'GET' && c.url === LIST)).toHaveLength(2),
    );
    const row = await rowOf('wrong-tab.csv');
    expect(undoButtonIn(row)).toBeTruthy();
    expect(within(row).getByText(tr('recentImports.status.revertible'))).toBeTruthy();
    expect(screen.getByRole('list', { name: tr('recentImports.conflicts.label') })).toBeTruthy();
  });

  it('closes the dialog on a 409, says the backend sentence in the section, reads the list again and returns focus (FR-032, audit B2)', async () => {
    const sentence = tr('errors.SEO_META_IMPORT_NOT_REVERTIBLE');
    state.revert = () => Promise.reject(apiError(409, 'SEO_META_IMPORT_NOT_REVERTIBLE', sentence));
    renderSection();
    fireEvent.click(undoButtonIn(await rowOf('wrong-tab.csv')));
    fireEvent.click(
      within(dialog()).getByRole('button', { name: tr('recentImports.confirm.action') }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const statusLine = screen.getByTestId('seo-recent-imports-status');
    await waitFor(() => expect(statusLine.textContent).toContain(sentence));
    expect(statusLine.getAttribute('data-tone')).toBe('warning');
    await waitFor(() =>
      expect(state.calls.filter((c) => c.method === 'GET' && c.url === LIST)).toHaveLength(2),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('region', { name: tr('recentImports.title') })),
    );
  });

  it('treats a 404 like a 409: closes the dialog, says the sentence in the section, reloads, returns focus (code review, round 3)', async () => {
    const sentence = 'This import no longer exists.';
    state.revert = () => Promise.reject(apiError(404, 'NOT_FOUND', sentence));
    renderSection();
    fireEvent.click(undoButtonIn(await rowOf('wrong-tab.csv')));
    fireEvent.click(
      within(dialog()).getByRole('button', { name: tr('recentImports.confirm.action') }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const statusLine = screen.getByTestId('seo-recent-imports-status');
    await waitFor(() => expect(statusLine.textContent).toContain(sentence));
    expect(statusLine.getAttribute('data-tone')).toBe('warning');
    await waitFor(() =>
      expect(state.calls.filter((c) => c.method === 'GET' && c.url === LIST)).toHaveLength(2),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('region', { name: tr('recentImports.title') })),
    );
  });

  it('keeps the undo result when the list cannot be read again afterwards, and says the reload failed', async () => {
    const result: SeoMetaImportRevertResult = {
      reverted: 1180,
      conflictCount: 1,
      conflicts: [
        { entityType: 'category', entityId: CATEGORY, key: null, language: 'pl-PL', reason: 'missing' },
      ],
      undoStatus: 'partially_reverted',
    };
    state.revert = () => Promise.resolve({ data: result });
    renderSection();
    fireEvent.click(undoButtonIn(await rowOf('wrong-tab.csv')));
    state.list = () => Promise.reject(new Error('down'));
    fireEvent.click(
      within(dialog()).getByRole('button', { name: tr('recentImports.confirm.action') }),
    );
    expect(await screen.findByText(tr('recentImports.error.load'))).toBeTruthy();
    expect(
      screen.getByText(tr('recentImports.result.partiallyReverted', { count: 1180, conflicts: 1 })),
    ).toBeTruthy();
    expect(screen.getByRole('list', { name: tr('recentImports.conflicts.label') })).toBeTruthy();
  });

  it('words a failure the server did not explain in the module’s own sentence', async () => {
    state.revert = () => Promise.reject(new Error('network'));
    renderSection();
    fireEvent.click(undoButtonIn(await rowOf('wrong-tab.csv')));
    fireEvent.click(
      within(dialog()).getByRole('button', { name: tr('recentImports.confirm.action') }),
    );
    await waitFor(() =>
      expect(within(dialog()).getByRole('alert').textContent).toBe(tr('recentImports.error.undo')),
    );
  });

  it('words the counts in the confirmation in Polish, for 0 as well', async () => {
    state.list = () =>
      Promise.resolve({
        data: [importOf({ id: IMPORT_A, counts: { created: 1, updated: 3, removed: 5, unchanged: 0, refused: 0 } })],
      });
    renderSection({ language: 'pl' });
    fireEvent.click(
      within(await rowOf('seo-meta.csv')).getByRole('button', {
        name: new RegExp(tr('recentImports.undo', {}, plBundle)),
      }),
    );
    const question = within(dialog());
    expect(question.getByText(trPlural('recentImports.confirm.created', 1, {}, 'pl'))).toBeTruthy();
    expect(question.getByText(trPlural('recentImports.confirm.updated', 3, {}, 'pl'))).toBeTruthy();
    expect(question.getByText(trPlural('recentImports.confirm.removed', 5, {}, 'pl'))).toBeTruthy();
    expect(trPlural('recentImports.confirm.created', 1, {}, 'pl')).toBe('Utworzone nadpisania do usunięcia: 1');
  });

  it('does not speak of removed overrides when the import removed none (issue #3215)', async () => {
    state.list = () =>
      Promise.resolve({
        data: [importOf({ id: IMPORT_A, counts: { created: 1, updated: 3, removed: 0, unchanged: 0, refused: 0 } })],
      });
    renderSection();
    fireEvent.click(undoButtonIn(await rowOf('seo-meta.csv')));
    const question = within(dialog());
    expect(question.getByText(trPlural('recentImports.confirm.created', 1))).toBeTruthy();
    expect(question.queryByText(trPlural('recentImports.confirm.removed', 0))).toBeNull();
    expect(question.getAllByRole('listitem')).toHaveLength(2);
  });

  it('puts Undo among the card actions on a phone: no card ends with a bare label (audit B3)', async () => {
    mobile = true;
    const { container } = renderSection();
    await screen.findAllByText('wrong-tab.csv');
    const card = screen.getAllByText('wrong-tab.csv')[0]!.closest('.b2b-responsive-card') as HTMLElement;
    expect(card).not.toBeNull();
    expect(
      within(card.querySelector('.b2b-responsive-card__actions') as HTMLElement).getByRole('button', {
        name: new RegExp(tr('recentImports.undo')),
      }),
    ).toBeTruthy();
    for (const line of container.querySelectorAll('.b2b-responsive-card > div')) {
      expect(line.textContent?.trim().endsWith(':')).toBe(false);
    }
  });

  it('names the row on the undo button', async () => {
    renderSection();
    const row = await rowOf('wrong-tab.csv');
    expect(undoButtonIn(row).getAttribute('aria-label')).toContain('wrong-tab.csv');
    expect(undoButtonIn(row).textContent).toContain(tr('recentImports.undo'));
  });
});

describe('RecentImports — states', () => {
  it('shows a loading state while the list is on its way, in a status region that stays mounted', async () => {
    let release: (value: unknown) => void = () => undefined;
    state.list = () => new Promise((resolve) => (release = resolve));
    renderSection();
    const region = screen.getByTestId('seo-recent-imports-loading');
    expect(region.getAttribute('role')).toBe('status');
    expect(region.textContent).toBe(tr('recentImports.loading'));
    expect(screen.queryByRole('table')).toBeNull();
    release({ data: IMPORTS });
    await rowOf('wrong-tab.csv');
    // The same element, still mounted, now empty.
    expect(screen.getByTestId('seo-recent-imports-loading')).toBe(region);
    expect(region.textContent).toBe('');
  });

  it('focuses the section, without scrolling twice, when the address names #recent-imports', async () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    renderSection({ url: '/seo#recent-imports' });
    await rowOf('wrong-tab.csv');
    const section = screen.getByRole('region', { name: tr('recentImports.title') });
    await waitFor(() => expect(document.activeElement).toBe(section));
    expect(focus.mock.contexts).toContain(section);
    expect(focus.mock.calls.find((_call, index) => focus.mock.contexts[index] === section)?.[0]).toEqual({
      preventScroll: true,
    });
    focus.mockRestore();
  });

  it('shows the empty state with one action to the import centre', async () => {
    state.list = () => Promise.resolve({ data: [] });
    renderSection();
    expect(await screen.findByText(tr('recentImports.empty.title'))).toBeTruthy();
    expect(screen.getByText(tr('recentImports.empty.description'))).toBeTruthy();
    expect(
      screen.getByRole('link', { name: tr('recentImports.empty.action') }).getAttribute('href'),
    ).toBe('/import-export#seo-meta');
  });

  it('offers no link to the import centre while import_export is off, and still lists the imports (research R-11)', async () => {
    state.list = () => Promise.resolve({ data: [] });
    renderSection({ present: ['seo'], absent: ['import_export'] });
    expect(await screen.findByText(tr('recentImports.empty.title'))).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    cleanup();
    state.list = () => Promise.resolve({ data: IMPORTS });
    renderSection({ present: ['seo'], absent: ['import_export'] });
    expect(undoButtonIn(await rowOf('wrong-tab.csv'))).toBeTruthy();
  });

  it('shows the error with a retry that reads the list again', async () => {
    state.list = () => Promise.reject(new Error('down'));
    renderSection();
    expect(await screen.findByText(tr('recentImports.error.load'))).toBeTruthy();
    state.list = () => Promise.resolve({ data: IMPORTS });
    fireEvent.click(screen.getByRole('button', { name: tr('recentImports.retry') }));
    expect(await rowOf('wrong-tab.csv')).toBeTruthy();
    expect(state.calls.filter((c) => c.url === LIST)).toHaveLength(2);
  });

  it('says why nothing is shown to an administrator without catalog:write, and asks nothing', async () => {
    renderSection({ permissions: ['catalog:read'] });
    expect(await screen.findByText(tr('recentImports.readOnly'))).toBeTruthy();
    expect(state.calls).toEqual([]);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('speaks Polish to a Polish administrator', async () => {
    renderSection({ language: 'pl' });
    const row = await rowOf('wrong-tab.csv');
    expect(
      screen.getByRole('heading', { name: tr('recentImports.title', {}, plBundle) }),
    ).toBeTruthy();
    expect(within(row).getByText(tr('recentImports.status.revertible', {}, plBundle))).toBeTruthy();
    expect(
      within(row).getByRole('button', { name: new RegExp(tr('recentImports.undo', {}, plBundle)) }),
    ).toBeTruthy();
  });

  it('mounts its live region before it has text', async () => {
    renderSection();
    await rowOf('wrong-tab.csv');
    const region = screen.getByTestId('seo-recent-imports-status');
    expect(region.getAttribute('role') ?? region.getAttribute('aria-live')).toBeTruthy();
  });
});

describe('RecentImports — accessibility', () => {
  const RULES = {
    runOnly: {
      type: 'tag' as const,
      values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
    },
    rules: { 'color-contrast': { enabled: false } },
  };
  const violations = (result: axe.AxeResults): string[] =>
    result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);

  it('is axe-clean with rows', async () => {
    const { container } = renderSection();
    await rowOf('wrong-tab.csv');
    expect(violations(await axe.run(container, RULES))).toEqual([]);
  });

  it('is axe-clean with the conflicts listed after an undo', async () => {
    state.revert = () =>
      Promise.resolve({
        data: {
          reverted: 2,
          conflictCount: 1,
          conflicts: [
            {
              entityType: 'category',
              entityId: CATEGORY,
              key: null,
              language: 'pl-PL',
              reason: 'changed_since_operation',
            },
          ],
          undoStatus: 'partially_reverted',
        } satisfies SeoMetaImportRevertResult,
      });
    const { container } = renderSection();
    fireEvent.click(undoButtonIn(await rowOf('wrong-tab.csv')));
    fireEvent.click(
      within(dialog()).getByRole('button', { name: tr('recentImports.confirm.action') }),
    );
    await screen.findByRole('list', { name: tr('recentImports.conflicts.label') });
    expect(violations(await axe.run(container, RULES))).toEqual([]);
  });

  it('is axe-clean empty and read-only', async () => {
    state.list = () => Promise.resolve({ data: [] });
    const empty = renderSection();
    await screen.findByText(tr('recentImports.empty.title'));
    expect(violations(await axe.run(empty.container, RULES))).toEqual([]);
    cleanup();
    const readOnly = renderSection({ permissions: ['catalog:read'] });
    await screen.findByText(tr('recentImports.readOnly'));
    expect(violations(await axe.run(readOnly.container, RULES))).toEqual([]);
  });
});
