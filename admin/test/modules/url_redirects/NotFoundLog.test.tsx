import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { UrlRedirectChannelStatus, UrlRedirectNotFoundEntry } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { setMobileViewport } from '../../setup';

/**
 * `specs/213-url-redirects/` T099 (US6; `contracts/admin-api.md` §3) — the not-found log at
 * `/url-redirects/not-found`: per sales channel, the addresses visitors did not find, most hit
 * first or most recently seen first, each with its first and last time. **Create redirect** opens
 * the rule form prefilled with the address, the channel and the entry (which the save resolves);
 * **Dismiss** posts the dismissal and reads the list again. Dismissed and resolved entries show
 * only behind the include-dismissed filter. The paths dropped over the day's quotas are counted. An
 * operator who may only read sees neither action. The bundle is empty, so every string renders as
 * its `url_redirects.<key>` placeholder.
 */

const MODULE = 'url_redirects';
const k = (key: string): string => `${MODULE}.${key}`;

const CHANNEL_A = '00000000-0000-4000-8000-0000000099c1';
const CHANNEL_B = '00000000-0000-4000-8000-0000000099c2';
const ENTRY_OPEN = '00000000-0000-4000-8000-0000000099e1';
const ENTRY_DISMISSED = '00000000-0000-4000-8000-0000000099e2';
const ENTRY_LONG = '00000000-0000-4000-8000-0000000099e3';

function channelStatus(salesChannelId: string, code: string): UrlRedirectChannelStatus {
  return {
    salesChannelId,
    code,
    name: { en: `Shop ${code}` },
    active: true,
    anonymousAccess: true,
    revision: 1,
    compiledAt: '2026-12-18T09:30:00.000Z',
    failedSince: null,
    ruleCount: 0,
    exactCount: 0,
    patternCount: 0,
    prefixCount: 0,
    byteSize: 0,
    warnings: [],
    truncatedWarnings: 0,
    limits: { rules: { used: 0, max: 100000 }, patterns: { used: 0, max: 1000 } },
  };
}

function entry(id: string, path: string, overrides: Partial<UrlRedirectNotFoundEntry> = {}): UrlRedirectNotFoundEntry {
  return {
    id,
    salesChannelId: CHANNEL_A,
    path,
    truncated: false,
    hits: 1,
    firstSeenAt: '2026-12-01T08:00:00.000Z',
    lastSeenAt: '2026-12-19T08:00:00.000Z',
    dismissedAt: null,
    resolvedRuleId: null,
    ...overrides,
  };
}

const OPEN = entry(ENTRY_OPEN, '/old-drill.html', { hits: 412 });
const LONG = entry(ENTRY_LONG, `/${'x'.repeat(40)}`, { hits: 3, truncated: true });
const DISMISSED = entry(ENTRY_DISMISSED, '/gone-for-good', { hits: 9, dismissedAt: '2026-12-18T10:00:00.000Z' });

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; url: string }>,
  channels: [] as unknown[],
  entries: [] as unknown[],
  dismissedEntries: [] as unknown[],
  droppedLastDay: 0,
  failDismiss: false,
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: async (url: string) => {
        state.calls.push({ method: 'GET', url });
        if (url === '/api/v1/admin/url-redirects/channels') return { data: state.channels };
        if (url.startsWith('/api/v1/admin/url-redirects/not-found?')) {
          const query = new URLSearchParams(url.slice(url.indexOf('?') + 1));
          const data = query.get('includeDismissed') === 'true' ? [...state.entries, ...state.dismissedEntries] : state.entries;
          return { data, nextCursor: null, droppedLastDay: state.droppedLastDay };
        }
        return { data: null };
      },
      post: async (url: string) => {
        state.calls.push({ method: 'POST', url });
        if (state.failDismiss) throw new actual.ApiError(404, { error: { code: 'NOT_FOUND', message: 'Gone.' } } as never);
        return { data: { ...OPEN, dismissedAt: '2026-12-19T09:00:00.000Z' } };
      },
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { NotFoundLog } = await import('../../../../packages/modules/url_redirects/src/admin/pages/NotFoundLog');

function render(
  permissions: string[] = ['url_redirects:read', 'url_redirects:write'],
  entryPath = '/url-redirects/not-found',
  bundle: Record<string, Record<string, string>> = {},
) {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[entryPath]}>
        <NotFoundLog />
      </MemoryRouter>,
      { session: adminSession({ permissions }) },
    ),
    bundle,
  );
}

const listReads = () =>
  state.calls
    .filter((c) => c.method === 'GET' && c.url.startsWith('/api/v1/admin/url-redirects/not-found?'))
    .map((c) => new URLSearchParams(c.url.slice(c.url.indexOf('?') + 1)));

const rowOf = async (path: string): Promise<HTMLElement> => (await screen.findByText(path)).closest('tr') as HTMLElement;

describe('NotFoundLog (T099)', () => {
  beforeEach(() => {
    setMobileViewport(false);
    state.calls.length = 0;
    state.channels = [channelStatus(CHANNEL_A, 'retail'), channelStatus(CHANNEL_B, 'wholesale')];
    state.entries = [OPEN, LONG];
    state.dismissedEntries = [DISMISSED];
    state.droppedLastDay = 0;
    state.failDismiss = false;
  });
  afterEach(() => cleanup());

  it('lists the first channel\'s open entries, most hit first, with hits and first and last seen', async () => {
    render();
    const row = await rowOf('/old-drill.html');
    const [read] = listReads();
    expect(read?.get('channelId')).toBe(CHANNEL_A);
    expect(read?.get('sort')).toBe('hits');
    expect(read?.get('includeDismissed')).toBeNull();
    expect(within(row).getByTestId('not-found-hits').textContent).toBe('412');
    expect(within(row).getByTestId('not-found-first-seen').textContent).not.toBe('');
    expect(within(row).getByTestId('not-found-last-seen').textContent).not.toBe('');
    expect(screen.queryByText('/gone-for-good')).toBeNull();
  });

  it('says when a stored path was cut to its maximum length', async () => {
    render();
    const row = await rowOf(`/${'x'.repeat(40)}`);
    expect(within(row).getByText(k('notFound.truncated'))).toBeInTheDocument();
  });

  it('reads another channel, and sorts by last seen, when asked', async () => {
    render();
    await rowOf('/old-drill.html');
    fireEvent.change(screen.getByRole('combobox', { name: k('notFound.filter.channel') }), { target: { value: CHANNEL_B } });
    await waitFor(() => expect(listReads().at(-1)?.get('channelId')).toBe(CHANNEL_B));
    fireEvent.change(screen.getByRole('combobox', { name: k('notFound.sort.label') }), { target: { value: 'lastSeenAt' } });
    await waitFor(() => expect(listReads().at(-1)?.get('sort')).toBe('lastSeenAt'));
    expect(listReads().at(-1)?.get('channelId')).toBe(CHANNEL_B);
  });

  it('opens on the channel and sort its address names', async () => {
    render(undefined, `/url-redirects/not-found?channelId=${CHANNEL_B}&sort=lastSeenAt`);
    await rowOf('/old-drill.html');
    expect(listReads()[0]?.get('channelId')).toBe(CHANNEL_B);
    expect(listReads()[0]?.get('sort')).toBe('lastSeenAt');
  });

  it('shows dismissed entries behind the filter, marked and with no dismiss', async () => {
    render();
    await rowOf('/old-drill.html');
    fireEvent.click(screen.getByRole('checkbox', { name: k('notFound.filter.includeDismissed') }));
    const row = await rowOf('/gone-for-good');
    expect(listReads().at(-1)?.get('includeDismissed')).toBe('true');
    expect(within(row).getByText(k('notFound.state.dismissed'))).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: k('notFound.dismiss') })).toBeNull();
  });

  it('opens the rule form prefilled from Create redirect, coming back here', async () => {
    render();
    const row = await rowOf('/old-drill.html');
    const link = within(row).getByRole('link', { name: k('notFound.createRedirect') });
    const href = new URL(link.getAttribute('href') ?? '', 'http://admin.test');
    expect(href.pathname).toBe('/url-redirects/new');
    expect(href.searchParams.get('notFoundEntryId')).toBe(ENTRY_OPEN);
    expect(href.searchParams.get('source')).toBe('/old-drill.html');
    expect(href.searchParams.get('channelId')).toBe(CHANNEL_A);
    expect(href.searchParams.get('returnTo')).toMatch(/^\/url-redirects\/not-found/);
  });

  it('dismisses an entry, says so, and reads the list again', async () => {
    render();
    const row = await rowOf('/old-drill.html');
    fireEvent.click(within(row).getByRole('button', { name: k('notFound.dismiss') }));
    await waitFor(() =>
      expect(state.calls.filter((c) => c.method === 'POST')).toEqual([
        { method: 'POST', url: `/api/v1/admin/url-redirects/not-found/${ENTRY_OPEN}/dismiss` },
      ]),
    );
    expect(await screen.findByText(k('notFound.dismissed'))).toBeInTheDocument();
    await waitFor(() => expect(listReads()).toHaveLength(2));
  });

  it('says when a dismissal fails', async () => {
    state.failDismiss = true;
    render();
    const row = await rowOf('/old-drill.html');
    fireEvent.click(within(row).getByRole('button', { name: k('notFound.dismiss') }));
    expect(await screen.findByText(k('notFound.dismissFailed'))).toBeInTheDocument();
  });

  it('offers neither action to an operator who may only read', async () => {
    render(['url_redirects:read']);
    const row = await rowOf('/old-drill.html');
    expect(within(row).queryByRole('link', { name: k('notFound.createRedirect') })).toBeNull();
    expect(within(row).queryByRole('button', { name: k('notFound.dismiss') })).toBeNull();
  });

  it('counts the paths dropped over the last day, and only when there were some', async () => {
    render();
    await rowOf('/old-drill.html');
    expect(screen.queryByTestId('not-found-dropped')).toBeNull();
    cleanup();
    state.droppedLastDay = 37;
    render(undefined, undefined, { [MODULE]: { 'notFound.droppedLastDay': 'Dropped: {count}.' } });
    await rowOf('/old-drill.html');
    expect(screen.getByTestId('not-found-dropped').textContent).toBe('Dropped: 37.');
  });

  it('shows the kit empty state when nothing was logged', async () => {
    state.entries = [];
    render();
    const title = await screen.findByText(k('notFound.empty'));
    expect(title.closest('[data-empty-state="no-data"]')).not.toBeNull();
  });

  it('says there is no channel to read when there is none', async () => {
    state.channels = [];
    render();
    expect(await screen.findByText(k('status.noChannels'))).toBeInTheDocument();
    expect(listReads()).toHaveLength(0);
  });
});
