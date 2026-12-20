import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setMobileViewport } from '../../setup';
import { OTHER_ID, en, mine, renderScreen } from './fixtures';

/**
 * *My announcements* — the durable inbox (`contracts/admin-ui.md` §3.5,
 * research R-19; US5 — task T067).
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { get: (...args: unknown[]) => getSpy(...args), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const { MyAnnouncementsPage } = await import('../../../../packages/modules/staff_announcements/src/admin/pages/MyAnnouncementsPage');

const API = '/api/v1/admin/my-announcements';

const NEWEST_UNREAD = mine({ id: OTHER_ID, title: 'Holiday hours', publishedAt: '2026-12-14T10:00:00.000Z' });
const NEEDS_ACK = mine({
  id: '00000000-0000-4000-8000-000000021204',
  title: 'Safety rules',
  publishedAt: '2026-12-13T10:00:00.000Z',
  requiresAcknowledgement: true,
  firstReadAt: '2026-12-13T12:00:00.000Z',
});
const ACKNOWLEDGED = mine({
  id: '00000000-0000-4000-8000-000000021205',
  title: 'Dress code',
  publishedAt: '2026-12-12T10:00:00.000Z',
  requiresAcknowledgement: true,
  firstReadAt: '2026-12-12T12:00:00.000Z',
  acknowledgedAt: '2026-12-12T12:01:00.000Z',
});
const READ = mine({ title: 'New price policy', publishedAt: '2026-12-11T10:00:00.000Z', firstReadAt: '2026-12-11T12:00:00.000Z' });

let items = [NEWEST_UNREAD, NEEDS_ACK, ACKNOWLEDGED, READ];

beforeEach(() => {
  setMobileViewport(false);
  items = [NEWEST_UNREAD, NEEDS_ACK, ACKNOWLEDGED, READ];
  getSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (!path.startsWith(API)) return Promise.reject(new Error(`unexpected GET ${path}`));
    const state = new URL(path, 'http://x').searchParams.get('state') ?? 'all';
    const filtered = items.filter((item) =>
      state === 'unread'
        ? item.firstReadAt === null
        : state === 'unacknowledged'
          ? item.requiresAcknowledgement && item.acknowledgedAt === null
          : true,
    );
    return Promise.resolve({ items: filtered, nextCursor: null, unreadCount: 1 });
  });
});

const titles = (): string[] =>
  screen.getAllByRole('link').filter((link) => link.getAttribute('href')?.startsWith('/my-announcements/')).map((link) => link.textContent ?? '');

describe('MyAnnouncementsPage', () => {
  it('lists the caller’s announcements newest first, in the order the server answers', async () => {
    renderScreen(<MyAnnouncementsPage />, { permissions: [], path: '/my-announcements' });
    await screen.findByRole('link', { name: 'Holiday hours' });
    expect(titles()).toEqual(['Holiday hours', 'Safety rules', 'Dress code', 'New price policy']);
  });

  it('labels each state: unread, acknowledgement needed, acknowledged, read', async () => {
    renderScreen(<MyAnnouncementsPage />, { permissions: [], path: '/my-announcements' });
    await screen.findByRole('link', { name: 'Holiday hours' });
    const row = (title: string) => within(screen.getByRole('link', { name: title }).closest('tr') as HTMLElement);
    expect(row('Holiday hours').getByText(en('mine.state.unread'))).toBeInTheDocument();
    expect(row('Safety rules').getByText(en('mine.state.needsAcknowledgement'))).toBeInTheDocument();
    expect(row('Dress code').getByText(en('mine.state.acknowledged'))).toBeInTheDocument();
    expect(row('New price policy').getByText(en('mine.state.read'))).toBeInTheDocument();
  });

  it('links each row to the announcement', async () => {
    renderScreen(<MyAnnouncementsPage />, { permissions: [], path: '/my-announcements' });
    expect(await screen.findByRole('link', { name: 'Holiday hours' })).toHaveAttribute('href', `/my-announcements/${OTHER_ID}`);
  });

  it('filters to unread, and to those needing acknowledgement, through the server', async () => {
    const user = userEvent.setup();
    renderScreen(<MyAnnouncementsPage />, { permissions: [], path: '/my-announcements' });
    await screen.findByRole('link', { name: 'Holiday hours' });
    await user.click(screen.getByRole('tab', { name: en('mine.filter.unread') }));
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(`${API}?state=unread&limit=20`));
    await waitFor(() => expect(titles()).toEqual(['Holiday hours']));
    await user.click(screen.getByRole('tab', { name: en('mine.filter.unacknowledged') }));
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(`${API}?state=unacknowledged&limit=20`));
    await waitFor(() => expect(titles()).toEqual(['Safety rules']));
  });

  it('shows an empty state when nothing is addressed to the caller', async () => {
    items = [];
    renderScreen(<MyAnnouncementsPage />, { permissions: [], path: '/my-announcements' });
    expect(await screen.findByText(en('mine.empty.title'))).toBeInTheDocument();
  });

  it('shows a filtered empty state with a way back to all', async () => {
    const user = userEvent.setup();
    items = [READ];
    renderScreen(<MyAnnouncementsPage />, { permissions: [], path: '/my-announcements' });
    await screen.findByRole('link', { name: 'New price policy' });
    await user.click(screen.getByRole('tab', { name: en('mine.filter.unread') }));
    expect(await screen.findByText(en('mine.emptyFiltered.title'))).toBeInTheDocument();
  });
});
