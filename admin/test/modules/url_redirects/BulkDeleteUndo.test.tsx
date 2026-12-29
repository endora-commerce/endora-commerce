import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import type { UrlRedirectRule, UrlRedirectUndoConflict } from '@endora-commerce/contracts';
import { expectNoAxeViolations } from '../../helpers/axe';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { setMobileViewport } from '../../setup';

/**
 * `specs/213-url-redirects/` T122 (US9, owner ruling OD-1; `contracts/admin-api.md` §2a) — the undo
 * of a bulk delete on the rule list:
 *
 * - the confirmation says the deletion can be undone for 180 days (`bulkDelete.confirm`);
 * - after the delete the inline status region reads `bulkDelete.done` with an **Undo** button, which
 *   no timer takes away; it goes when the operator runs another bulk action or leaves the list;
 * - a full undo reads `bulkDelete.undone`; a partial one `bulkDelete.undonePartly` and lists each
 *   conflict by its source and reason (`undoConflict.*`), a `no_longer_valid` one followed by the
 *   sentence of its code (`errors.*`); a refused undo reads `bulkDelete.undoFailed`;
 * - focus stays on the status region.
 *
 * The bundle is empty, so every string renders as its `url_redirects.<key>` placeholder.
 */

const MODULE = 'url_redirects';
const k = (key: string): string => `${MODULE}.${key}`;

const CHANNEL = '00000000-0000-4000-8000-0000000122c1';
const RULE_1 = '00000000-0000-4000-8000-0000000122a1';
const RULE_2 = '00000000-0000-4000-8000-0000000122a2';
const OPERATION = '00000000-0000-4000-8000-0000000122e1';

function rule(overrides: Partial<UrlRedirectRule>): UrlRedirectRule {
  return {
    id: RULE_1,
    salesChannelId: CHANNEL,
    languageCode: null,
    matchType: 'exact',
    source: '/old-a',
    sourceDisplay: '/old-a',
    queryHandling: 'ignore',
    applies: 'always',
    statusCode: 301,
    target: { kind: 'path', path: '/new' },
    enabled: true,
    note: null,
    origin: 'manual',
    tier: 'public',
    importId: null,
    hitCount: 0,
    lastHitAt: null,
    version: 1,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    health: 'in_force',
    ...overrides,
  };
}

const ROWS = [rule({ id: RULE_1 }), rule({ id: RULE_2, source: '/old-b', sourceDisplay: '/old-b' })];

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; url: string; body?: unknown }>,
  rows: [] as unknown[],
  undo: { operationId: '', undoStatus: 'reverted', restored: 0, conflicts: [] as unknown[] } as Record<string, unknown>,
  refuseUndo: null as null | { status: number; code: string },
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: async (url: string) => {
        state.calls.push({ method: 'GET', url });
        if (url.startsWith('/api/v1/admin/url-redirects/rules')) return { data: state.rows, nextCursor: null };
        if (url.startsWith('/api/v1/admin/url-redirects/channels')) return { data: [{ salesChannelId: CHANNEL, code: 'retail' }] };
        if (url.startsWith('/api/v1/admin/sales-channels/')) return { languages: ['en'] };
        if (url.startsWith('/api/v1/admin/sales-channels')) return { items: [{ id: CHANNEL, code: 'retail', defaultLanguage: 'en' }], page: 1, pageSize: 100, total: 1 };
        return { data: null };
      },
      post: async (url: string, body?: unknown) => {
        state.calls.push({ method: 'POST', url, body });
        if (url.endsWith('/rules/bulk')) {
          const { ids, action } = body as { ids: string[]; action: string };
          return { data: { affected: ids.length, operationId: action === 'delete' ? OPERATION : null } };
        }
        if (url.endsWith('/undo')) {
          if (state.refuseUndo !== null) {
            const r = state.refuseUndo;
            state.refuseUndo = null;
            throw new actual.ApiError(r.status, { error: { code: r.code, message: 'Refused.' } } as never);
          }
          return { data: state.undo };
        }
        return { data: null };
      },
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { RulesList } = await import('../../../../packages/modules/url_redirects/src/admin/pages/RulesList');

function render() {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/url-redirects']}>
        <Routes>
          <Route
            path="/url-redirects"
            element={
              <>
                <RulesList />
                <Link to="/elsewhere">leave</Link>
              </>
            }
          />
          <Route path="/elsewhere" element={<Link to="/url-redirects">back</Link>} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions: ['url_redirects:read', 'url_redirects:write'] }) },
    ),
    {},
  );
}

const rowOf = (text: string): HTMLElement => screen.getByText(text).closest('tr') as HTMLElement;
const statusRegion = (): HTMLElement => screen.getByTestId('url-redirects-bulk-status');
const undoCalls = () => state.calls.filter((c) => c.url.endsWith('/undo'));

async function deleteBoth(): Promise<void> {
  await screen.findByText('/old-a');
  fireEvent.click(within(rowOf('/old-a')).getByRole('checkbox'));
  fireEvent.click(within(rowOf('/old-b')).getByRole('checkbox'));
  fireEvent.click(within(screen.getByTestId('url-redirects-bulk-bar')).getByRole('button', { name: k('bulk.delete') }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText(k('bulkDelete.confirm'))).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: k('bulk.delete') }));
  await within(statusRegion()).findByText(k('bulkDelete.done'));
}

describe('RulesList — the undo of a bulk delete (213 T122)', () => {
  beforeEach(() => {
    setMobileViewport(false);
    state.calls.length = 0;
    state.rows = ROWS;
    state.undo = { operationId: OPERATION, undoStatus: 'reverted', restored: 2, conflicts: [] };
    state.refuseUndo = null;
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('confirms with the 180 days, then offers Undo in the status region, which no timer removes', async () => {
    render();
    await deleteBoth();
    const undo = within(statusRegion()).getByRole('button', { name: k('bulkDelete.undo') });
    expect(undo).toBeInTheDocument();
    // Still there after a long wait: the region is not a timed toast.
    vi.useFakeTimers();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    vi.useRealTimers();
    expect(within(statusRegion()).getByRole('button', { name: k('bulkDelete.undo') })).toBeInTheDocument();
    await expectNoAxeViolations(document.body);
  });

  it('restores everything: posts the undo once, reads bulkDelete.undone and keeps focus on the status region', async () => {
    render();
    await deleteBoth();
    fireEvent.click(within(statusRegion()).getByRole('button', { name: k('bulkDelete.undo') }));
    await within(statusRegion()).findByText(k('bulkDelete.undone'));
    expect(undoCalls()).toHaveLength(1);
    expect(undoCalls()[0]?.url).toBe(`/api/v1/admin/url-redirects/operations/${OPERATION}/undo`);
    expect(within(statusRegion()).queryByRole('button', { name: k('bulkDelete.undo') })).toBeNull();
    await waitFor(() => expect(statusRegion()).toHaveFocus());
  });

  it('restores in part: reads bulkDelete.undonePartly and lists each conflict by its source and reason', async () => {
    const conflicts: UrlRedirectUndoConflict[] = [
      { ruleId: RULE_1, sourceDisplay: '/old-a', reason: 'source_taken', details: { ruleId: '00000000-0000-4000-8000-0000000122f1' } },
      { ruleId: RULE_2, sourceDisplay: '/old-b', reason: 'no_longer_valid', details: { code: 'URL_REDIRECT_LIMIT_REACHED' } },
    ];
    state.undo = { operationId: OPERATION, undoStatus: 'partially_reverted', restored: 0, conflicts };
    render();
    await deleteBoth();
    fireEvent.click(within(statusRegion()).getByRole('button', { name: k('bulkDelete.undo') }));
    await within(statusRegion()).findByText(k('bulkDelete.undonePartly'));
    const list = within(statusRegion()).getByRole('list');
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('/old-a');
    expect(items[0]).toHaveTextContent(k('undoConflict.source_taken'));
    expect(items[1]).toHaveTextContent('/old-b');
    expect(items[1]).toHaveTextContent(k('undoConflict.no_longer_valid'));
    expect(items[1]).toHaveTextContent(k('errors.URL_REDIRECT_LIMIT_REACHED'));
    await waitFor(() => expect(statusRegion()).toHaveFocus());
    await expectNoAxeViolations(document.body);
  });

  it('says a refused undo failed, in the status region', async () => {
    state.refuseUndo = { status: 409, code: 'URL_REDIRECT_OPERATION_ALREADY_UNDONE' };
    render();
    await deleteBoth();
    fireEvent.click(within(statusRegion()).getByRole('button', { name: k('bulkDelete.undo') }));
    await within(statusRegion()).findByText(k('bulkDelete.undoFailed'));
    await waitFor(() => expect(statusRegion()).toHaveFocus());
  });

  it('takes the Undo away on the next bulk action', async () => {
    render();
    await deleteBoth();
    fireEvent.click(within(rowOf('/old-a')).getByRole('checkbox'));
    fireEvent.click(within(screen.getByTestId('url-redirects-bulk-bar')).getByRole('button', { name: k('bulk.disable') }));
    await waitFor(() => expect(state.calls.filter((c) => c.url.endsWith('/rules/bulk'))).toHaveLength(2));
    await waitFor(() => expect(within(statusRegion()).queryByRole('button', { name: k('bulkDelete.undo') })).toBeNull());
  });

  it('takes the Undo away when the operator leaves the list', async () => {
    render();
    await deleteBoth();
    fireEvent.click(screen.getByRole('link', { name: 'leave' }));
    fireEvent.click(await screen.findByRole('link', { name: 'back' }));
    await screen.findByText('/old-a');
    expect(screen.queryByRole('button', { name: k('bulkDelete.undo') })).toBeNull();
  });
});
