import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { UrlRedirectOperation } from '@endora-commerce/contracts';
import { expectNoAxeViolations } from '../../helpers/axe';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { setMobileViewport } from '../../setup';

/**
 * `specs/213-url-redirects/` T122 (US9, owner ruling OD-1; `contracts/admin-api.md` §2a) — the
 * *Bulk deletions* page at `/url-redirects/deletions`: each deletion still undoable, newest first,
 * with when, who, how many, until when it can be undone and its status; the last conflicts of a
 * partial undo; **Undo** only with `url_redirects:write` and only on a row not `reverted`, which
 * posts `POST /operations/:id/undo` and says the result; the empty state.
 *
 * The bundle is empty, so every string renders as its `url_redirects.<key>` placeholder.
 */

const MODULE = 'url_redirects';
const k = (key: string): string => `${MODULE}.${key}`;

const OP_NONE = '00000000-0000-4000-8000-0000000122d1';
const OP_PARTLY = '00000000-0000-4000-8000-0000000122d2';
const OP_DONE = '00000000-0000-4000-8000-0000000122d3';
const ADMIN = '00000000-0000-4000-8000-0000000122b1';
const RULE = '00000000-0000-4000-8000-0000000122a1';
/** `adminSession`'s default administrator: the caller. */
const SELF = '00000000-0000-4000-8000-00000000ad01';

function operation(overrides: Partial<UrlRedirectOperation>): UrlRedirectOperation {
  return {
    id: OP_NONE,
    kind: 'bulk_delete',
    ruleCount: 12,
    requestedByAdminUserId: ADMIN,
    requestedByName: null,
    undoStatus: 'none',
    undoneAt: null,
    lastConflicts: null,
    expiresAt: '2027-06-18T10:00:00.000Z',
    createdAt: '2026-12-20T10:00:00.000Z',
    ...overrides,
  };
}

const OPERATIONS: UrlRedirectOperation[] = [
  operation({ id: OP_NONE, ruleCount: 12 }),
  operation({
    id: OP_PARTLY,
    ruleCount: 3,
    undoStatus: 'partially_reverted',
    undoneAt: '2026-12-19T11:00:00.000Z',
    lastConflicts: [{ ruleId: RULE, sourceDisplay: '/taken-now', reason: 'source_taken', details: { ruleId: '00000000-0000-4000-8000-0000000122f1' } }],
    createdAt: '2026-12-19T10:00:00.000Z',
  }),
  operation({ id: OP_DONE, ruleCount: 7, undoStatus: 'reverted', undoneAt: '2026-12-18T11:00:00.000Z', createdAt: '2026-12-18T10:00:00.000Z' }),
];

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; url: string }>,
  operations: [] as unknown[],
  undo: { operationId: '', undoStatus: 'reverted', restored: 0, conflicts: [] as unknown[] } as Record<string, unknown>,
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: async (url: string) => {
        state.calls.push({ method: 'GET', url });
        if (url.startsWith('/api/v1/admin/url-redirects/operations')) return { data: state.operations, nextCursor: null };
        return { data: null };
      },
      post: async (url: string) => {
        state.calls.push({ method: 'POST', url });
        return { data: state.undo };
      },
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { Deletions } = await import('../../../../packages/modules/url_redirects/src/admin/pages/Deletions');

function render(permissions: string[] = ['url_redirects:read', 'url_redirects:write']) {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/url-redirects/deletions']}>
        <Deletions />
      </MemoryRouter>,
      { session: adminSession({ permissions }) },
    ),
    {},
  );
}

const rows = (): HTMLElement[] => screen.getAllByRole('row').slice(1);

describe('Deletions (213 T122)', () => {
  beforeEach(() => {
    setMobileViewport(false);
    state.calls.length = 0;
    state.operations = OPERATIONS;
    state.undo = { operationId: OP_NONE, undoStatus: 'reverted', restored: 12, conflicts: [] };
  });
  afterEach(() => cleanup());

  it('lists each deletion with its columns and status, and Undo only on the rows not reverted', async () => {
    render();
    await waitFor(() => expect(rows()).toHaveLength(3));
    for (const column of ['createdAt', 'requestedBy', 'ruleCount', 'expiresAt', 'status']) {
      expect(screen.getByRole('columnheader', { name: k(`deletions.column.${column}`) })).toBeInTheDocument();
    }
    const [none, partly, done] = rows() as [HTMLElement, HTMLElement, HTMLElement];
    expect(none).toHaveTextContent('12');
    expect(none).toHaveTextContent(k('deletions.status.none'));
    expect(partly).toHaveTextContent(k('deletions.status.partially_reverted'));
    expect(done).toHaveTextContent(k('deletions.status.reverted'));
    expect(within(none).getByRole('button', { name: k('bulkDelete.undo') })).toBeInTheDocument();
    expect(within(partly).getByRole('button', { name: k('bulkDelete.undo') })).toBeInTheDocument();
    expect(within(done).queryByRole('button', { name: k('bulkDelete.undo') })).toBeNull();
    // The last conflicts of a partial undo, by source and reason.
    expect(partly).toHaveTextContent('/taken-now');
    expect(partly).toHaveTextContent(k('undoConflict.source_taken'));
    expect(state.calls[0]?.url).toMatch(/^\/api\/v1\/admin\/url-redirects\/operations/);
    await expectNoAxeViolations(document.body);
  });

  it('shows no Undo to an operator who may only read', async () => {
    render(['url_redirects:read']);
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.queryByRole('button', { name: k('bulkDelete.undo') })).toBeNull();
  });

  it('undoes a deletion, says the result and reads the list again', async () => {
    render();
    await waitFor(() => expect(rows()).toHaveLength(3));
    const before = state.calls.filter((c) => c.method === 'GET').length;
    fireEvent.click(within(rows()[0] as HTMLElement).getByRole('button', { name: k('bulkDelete.undo') }));
    await screen.findByText(k('bulkDelete.undone'));
    expect(state.calls.filter((c) => c.method === 'POST').map((c) => c.url)).toEqual([`/api/v1/admin/url-redirects/operations/${OP_NONE}/undo`]);
    await waitFor(() => expect(state.calls.filter((c) => c.method === 'GET').length).toBeGreaterThan(before));
  });

  it('shows the administrator\'s name', async () => {
    // 213 T160: the name beside the id, read by the backend.
    state.operations = [operation({ requestedByName: 'Grace Hopper' })];
    render();
    await waitFor(() => expect(rows()).toHaveLength(1));
    const [row] = rows() as [HTMLElement];
    expect(row).toHaveTextContent('Grace Hopper');
    expect(row).not.toHaveTextContent(ADMIN);
  });

  it('falls back to the id when the name is null', async () => {
    state.operations = [operation({ requestedByName: null })];
    render();
    await waitFor(() => expect(rows()).toHaveLength(1));
    const [row] = rows() as [HTMLElement];
    expect(within(row).getByText(ADMIN)).toHaveClass('font-mono');
  });

  it('shows You for the caller\'s own row even when a name is present', async () => {
    state.operations = [operation({ requestedByAdminUserId: SELF, requestedByName: 'Ada Min' })];
    render();
    await waitFor(() => expect(rows()).toHaveLength(1));
    const [row] = rows() as [HTMLElement];
    expect(row).toHaveTextContent(k('deletions.requestedBy.you'));
    expect(row).not.toHaveTextContent('Ada Min');
  });

  it('says when no bulk deletion can be undone', async () => {
    state.operations = [];
    render();
    expect(await screen.findByText(k('deletions.empty'))).toBeInTheDocument();
    await expectNoAxeViolations(document.body);
  });
});
