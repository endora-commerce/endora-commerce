import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { UrlRedirectImportSummary } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { setMobileViewport } from '../../setup';

/**
 * `specs/213-url-redirects/` T081 (US2; `contracts/admin-api.md` §2) — the Imports screen at
 * `/url-redirects/imports`: the applied imports, newest first, with their file name, time and
 * counts, and an undo for each one that can still be undone. The undo asks through the kit dialog,
 * posts `POST /imports/:id/revert`, says how many rules it put back and lists the rules changed
 * since the import as conflicts, each linking to its rule; a refused undo says why in the module's
 * words. An operator who may only read sees no undo. The bundle is empty, so every string renders
 * as its `url_redirects.<key>` placeholder.
 */

const MODULE = 'url_redirects';
const k = (key: string): string => `${MODULE}.${key}`;

const IMPORT_A = '00000000-0000-4000-8000-0000000081a1';
const IMPORT_B = '00000000-0000-4000-8000-0000000081a2';
const IMPORT_C = '00000000-0000-4000-8000-0000000081a3';
const CONFLICT_RULE = '00000000-0000-4000-8000-0000000081b1';

const IMPORTS: UrlRedirectImportSummary[] = [
  {
    id: IMPORT_A,
    fileName: 'migration.csv',
    createdCount: 978,
    updatedCount: 1,
    deletedCount: 1,
    unchangedCount: 1,
    createdAt: '2026-12-19T08:00:00.000Z',
    revertedAt: null,
    revertible: true,
  },
  {
    id: IMPORT_B,
    fileName: 'old.csv',
    createdCount: 2,
    updatedCount: 0,
    deletedCount: 0,
    unchangedCount: 0,
    createdAt: '2026-12-18T08:00:00.000Z',
    revertedAt: '2026-12-18T09:00:00.000Z',
    revertible: false,
  },
  {
    id: IMPORT_C,
    fileName: 'ancient.csv',
    createdCount: 5,
    updatedCount: 0,
    deletedCount: 0,
    unchangedCount: 0,
    createdAt: '2026-01-01T08:00:00.000Z',
    revertedAt: null,
    revertible: false,
  },
];

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; url: string }>,
  imports: [] as unknown[],
  revert: { reverted: 0, conflicts: [] as Array<{ ruleId: string; sourceDisplay: string; reason: string }> },
  refuse: null as null | { status: number; code: string },
  failList: false,
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: async (url: string) => {
        state.calls.push({ method: 'GET', url });
        if (url === '/api/v1/admin/url-redirects/imports') {
          if (state.failList) throw new actual.ApiError(500, { error: { code: 'INTERNAL', message: 'Down.' } } as never);
          return { data: state.imports };
        }
        return { data: null };
      },
      post: async (url: string) => {
        state.calls.push({ method: 'POST', url });
        if (state.refuse !== null) {
          const r = state.refuse;
          state.refuse = null;
          throw new actual.ApiError(r.status, { error: { code: r.code, message: 'Refused.' } } as never);
        }
        return { data: state.revert };
      },
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { Imports } = await import('../../../../packages/modules/url_redirects/src/admin/pages/Imports');

function render(permissions: string[] = ['url_redirects:read', 'url_redirects:write']) {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/url-redirects/imports']}>
        <Imports />
      </MemoryRouter>,
      { session: adminSession({ permissions }) },
    ),
    {},
  );
}

const rowOf = async (fileName: string): Promise<HTMLElement> => (await screen.findByText(fileName)).closest('tr') as HTMLElement;

describe('Imports (T081)', () => {
  beforeEach(() => {
    setMobileViewport(false);
    state.calls.length = 0;
    state.imports = IMPORTS;
    state.revert = { reverted: 0, conflicts: [] };
    state.refuse = null;
    state.failList = false;
  });
  afterEach(() => cleanup());

  it('lists the applied imports with their file name and counts', async () => {
    render();
    const row = await rowOf('migration.csv');
    expect(state.calls).toContainEqual({ method: 'GET', url: '/api/v1/admin/url-redirects/imports' });
    expect(within(row).getByTestId('import-created').textContent).toBe('978');
    expect(within(row).getByTestId('import-updated').textContent).toBe('1');
    expect(within(row).getByTestId('import-deleted').textContent).toBe('1');
    expect(within(row).getByTestId('import-created-at').textContent).not.toBe('');
  });

  // Issue #3130 — the button opens the centre at the redirects card, and only a role that finds an import there has it.
  it('sends an operator who may write to the redirects card, with and without imports', async () => {
    const { unmount } = render();
    await rowOf('migration.csv');
    expect(screen.getByRole('link', { name: k('imports.openImportCentre') }).getAttribute('href')).toBe('/import-export#url-redirects');
    unmount();
    state.imports = [];
    render();
    await screen.findByText(k('imports.empty'));
    expect(screen.getByRole('link', { name: k('imports.openImportCentre') }).getAttribute('href')).toBe('/import-export#url-redirects');
  });

  it('offers no import to an operator who may only read, with and without imports', async () => {
    const { unmount } = render(['url_redirects:read']);
    await rowOf('migration.csv');
    expect(screen.queryByRole('link', { name: k('imports.openImportCentre') })).toBeNull();
    unmount();
    state.imports = [];
    render(['url_redirects:read']);
    await screen.findByText(k('imports.empty'));
    expect(screen.queryByRole('link', { name: k('imports.openImportCentre') })).toBeNull();
  });

  it('says an import was undone, or can no longer be undone, instead of offering the undo', async () => {
    render();
    const undone = await rowOf('old.csv');
    expect(within(undone).getByText(k('imports.reverted'))).toBeInTheDocument();
    expect(within(undone).queryByRole('button', { name: k('imports.revert') })).toBeNull();
    const old = await rowOf('ancient.csv');
    expect(within(old).getByText(k('imports.notRevertible'))).toBeInTheDocument();
    expect(within(old).queryByRole('button', { name: k('imports.revert') })).toBeNull();
  });

  it('undoes an import after the dialog, and lists the rules changed since as conflicts', async () => {
    state.revert = { reverted: 979, conflicts: [{ ruleId: CONFLICT_RULE, sourceDisplay: '/old-page', reason: 'changed_since_operation' }] };
    render();
    const row = await rowOf('migration.csv');
    fireEvent.click(within(row).getByRole('button', { name: k('imports.revert') }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(k('imports.revertConfirm'))).toBeInTheDocument();
    expect(state.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: k('imports.revert') }));
    await waitFor(() =>
      expect(state.calls.filter((c) => c.method === 'POST')).toEqual([
        { method: 'POST', url: `/api/v1/admin/url-redirects/imports/${IMPORT_A}/revert` },
      ]),
    );
    expect(await screen.findByText(k('imports.revertDone'))).toBeInTheDocument();
    const conflicts = screen.getByRole('list', { name: k('imports.conflicts') });
    expect(within(conflicts).getByRole('link', { name: '/old-page' })).toHaveAttribute('href', `/url-redirects/${CONFLICT_RULE}`);
    // The list is read again, so the import shows as undone.
    await waitFor(() => expect(state.calls.filter((c) => c.method === 'GET' && c.url.endsWith('/imports'))).toHaveLength(2));
  });

  it('says why an undo was refused, in the module\'s words', async () => {
    state.refuse = { status: 409, code: 'URL_REDIRECT_IMPORT_NOT_REVERTIBLE' };
    render();
    const row = await rowOf('migration.csv');
    fireEvent.click(within(row).getByRole('button', { name: k('imports.revert') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: k('imports.revert') }));
    expect(await screen.findByText(k('errors.URL_REDIRECT_IMPORT_NOT_REVERTIBLE'))).toBeInTheDocument();
  });

  it('offers no undo to an operator who may only read', async () => {
    render(['url_redirects:read']);
    const row = await rowOf('migration.csv');
    expect(within(row).queryByRole('button', { name: k('imports.revert') })).toBeNull();
  });

  it('shows the kit empty state when nothing was imported, pointing to the import centre', async () => {
    state.imports = [];
    render();
    const title = await screen.findByText(k('imports.empty'));
    expect(title.closest('[data-empty-state="no-data"]')).not.toBeNull();
    expect(screen.getByRole('link', { name: k('imports.openImportCentre') })).toHaveAttribute('href', '/import-export#url-redirects');
  });

  it('offers a retry when the list cannot be read', async () => {
    state.failList = true;
    render();
    expect(await screen.findByText('Down.')).toBeInTheDocument();
    state.failList = false;
    fireEvent.click(screen.getByRole('button', { name: 'core.common.action.retry' }));
    expect(await screen.findByText('migration.csv')).toBeInTheDocument();
  });
});
