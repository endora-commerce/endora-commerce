import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setMobileViewport } from '../../setup';
import { OTHER_ID, SALES_ROLE_ID, SUPPORT_ROLE_ID, audienceOptions, en, listItem, renderScreen } from './fixtures';

/**
 * The management list (`specs/212-staff-announcements/contracts/admin-ui.md` §3.1;
 * US6 AS-3, AS-4 — task T060).
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { get: (...args: unknown[]) => getSpy(...args), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const { StaffAnnouncementsPage } = await import(
  '../../../../packages/modules/staff_announcements/src/admin/pages/StaffAnnouncementsPage'
);

const API = '/api/v1/admin/staff-announcements';

const DRAFT = listItem({
  id: OTHER_ID,
  title: 'Holiday hours',
  status: 'draft',
  publishedAt: null,
  progress: null,
  audience: [
    { kind: 'role', refId: SALES_ROLE_ID },
    { kind: 'role', refId: SUPPORT_ROLE_ID },
  ],
});
const PUBLISHED = listItem({
  requiresAcknowledgement: true,
  progress: { recipients: 15, read: 12, acknowledged: 9 },
});
const WITHDRAWN = listItem({
  id: '00000000-0000-4000-8000-000000021203',
  title: 'Old rule',
  status: 'withdrawn',
  audience: [{ kind: 'everyone' }],
  progress: { recipients: 3, read: 1, acknowledged: null },
});

let items = [DRAFT, PUBLISHED, WITHDRAWN];
let failList = false;

beforeEach(() => {
  setMobileViewport(false);
  items = [DRAFT, PUBLISHED, WITHDRAWN];
  failList = false;
  getSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path === `${API}/audience-options`) return Promise.resolve(audienceOptions());
    if (path.startsWith(API)) {
      if (failList) {
        failList = false;
        return Promise.reject(new Error('boom'));
      }
      const status = new URL(path, 'http://x').searchParams.get('status');
      return Promise.resolve({ items: items.filter((item) => !status || item.status === status), nextCursor: null });
    }
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

const rowOf = (title: string): HTMLElement => screen.getByRole('link', { name: title }).closest('tr') as HTMLElement;

describe('StaffAnnouncementsPage', () => {
  it('lists title, author, status, publication date, recipients and progress', async () => {
    renderScreen(<StaffAnnouncementsPage />, { path: '/staff-announcements', pattern: '/staff-announcements' });
    await screen.findByRole('link', { name: 'New price policy' });
    const headers = screen.getAllByRole('columnheader').map((cell) => cell.textContent);
    expect(headers).toEqual([
      en('list.column.title'),
      en('list.column.author'),
      en('list.column.status'),
      en('list.column.published'),
      en('list.column.recipients'),
      en('list.column.progress'),
    ]);
    const published = within(rowOf('New price policy'));
    expect(published.getByText('Ada Min')).toBeInTheDocument();
    expect(published.getByText(en('status.published'))).toBeInTheDocument();
    expect(published.getByText('Sales representative')).toBeInTheDocument();
    expect(published.getByText(en('list.progress.read', { read: 12, recipients: 15 }))).toBeInTheDocument();
    expect(published.getByText(en('list.progress.acknowledged', { count: 9 }))).toBeInTheDocument();
  });

  it('labels each status from the bundle, never with the raw code', async () => {
    renderScreen(<StaffAnnouncementsPage />, { path: '/staff-announcements', pattern: '/staff-announcements' });
    await screen.findByRole('link', { name: 'Holiday hours' });
    expect(within(rowOf('Holiday hours')).getByText(en('status.draft'))).toBeInTheDocument();
    expect(within(rowOf('Old rule')).getByText(en('status.withdrawn'))).toBeInTheDocument();
    expect(screen.queryByText('draft')).toBeNull();
    expect(screen.queryByText('withdrawn')).toBeNull();
  });

  it('summarises recipients: Everyone, or the first role and "+n" — a draft’s roles named from the audience options', async () => {
    renderScreen(<StaffAnnouncementsPage />, { path: '/staff-announcements', pattern: '/staff-announcements' });
    await screen.findByRole('link', { name: 'Holiday hours' });
    expect(within(rowOf('Old rule')).getByText(en('list.recipients.everyone'))).toBeInTheDocument();
    const draft = within(rowOf('Holiday hours'));
    expect(draft.getByText('Sales representative')).toBeInTheDocument();
    expect(draft.getByText(en('list.recipients.more', { count: 1 }))).toBeInTheDocument();
    expect(draft.getByText(en('list.progress.none'))).toBeInTheDocument();
    // Progress of an announcement that does not ask for acknowledgement says nothing about it.
    expect(within(rowOf('Old rule')).queryByText(/acknowledged/)).toBeNull();
  });

  it('names the roles behind "+n" to keyboard, touch and screen reader through a disclosure button (review B4)', async () => {
    const user = userEvent.setup();
    renderScreen(<StaffAnnouncementsPage />, { path: '/staff-announcements', pattern: '/staff-announcements' });
    await screen.findByRole('link', { name: 'Holiday hours' });
    const draft = within(rowOf('Holiday hours'));
    expect(draft.queryByText('Support')).toBeNull();
    const more = draft.getByRole('button', { name: new RegExp(`^\\${en('list.recipients.more', { count: 1 })}`) });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(more).not.toHaveAttribute('title');
    expect(more.textContent).toContain(en('list.recipients.moreHint'));
    more.focus();
    await user.keyboard('{Enter}');
    expect(draft.getByText('Support')).toBeInTheDocument();
    const less = draft.getByRole('button', { name: en('list.recipients.less') });
    expect(less).toHaveAttribute('aria-expanded', 'true');
    expect(less).toHaveFocus();
    await user.click(less);
    expect(draft.queryByText('Support')).toBeNull();
    expect(draft.getByRole('button', { name: new RegExp(`^\\${en('list.recipients.more', { count: 1 })}`) })).toHaveFocus();
  });

  it('opens a row on its title, and offers no delete control in any row (US6 AS-4)', async () => {
    renderScreen(<StaffAnnouncementsPage />, { path: '/staff-announcements', pattern: '/staff-announcements' });
    expect(await screen.findByRole('link', { name: 'New price policy' })).toHaveAttribute(
      'href',
      `/staff-announcements/${PUBLISHED.id}`,
    );
    expect(screen.queryByRole('button', { name: /delete/i })).toBeNull();
  });

  it('has one primary New announcement action', async () => {
    renderScreen(<StaffAnnouncementsPage />, { path: '/staff-announcements', pattern: '/staff-announcements' });
    expect(await screen.findAllByRole('link', { name: en('list.new') })).not.toHaveLength(0);
    expect(screen.getAllByRole('link', { name: en('list.new') })[0]).toHaveAttribute('href', '/staff-announcements/new');
  });

  it('filters by status through the server', async () => {
    const user = userEvent.setup();
    renderScreen(<StaffAnnouncementsPage />, { path: '/staff-announcements', pattern: '/staff-announcements' });
    await screen.findByRole('link', { name: 'New price policy' });
    await user.click(screen.getByRole('tab', { name: en('list.filter.draft') }));
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(`${API}?status=draft&limit=20`));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'New price policy' })).toBeNull());
    expect(screen.getByRole('link', { name: 'Holiday hours' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: en('list.filter.draft') })).toHaveAttribute('aria-selected', 'true');
  });

  it('shows an empty state with the New announcement action when there are none', async () => {
    items = [];
    renderScreen(<StaffAnnouncementsPage />, { path: '/staff-announcements', pattern: '/staff-announcements' });
    expect(await screen.findByText(en('list.empty.title'))).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: en('list.new') }).length).toBeGreaterThanOrEqual(2);
  });

  it('shows a friendly error with a retry, never the raw server message', async () => {
    const user = userEvent.setup();
    failList = true;
    renderScreen(<StaffAnnouncementsPage />, { path: '/staff-announcements', pattern: '/staff-announcements' });
    expect(await screen.findByText(en('list.error.load'))).toBeInTheDocument();
    expect(screen.queryByText('boom')).toBeNull();
    await user.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByRole('link', { name: 'New price policy' })).toBeInTheDocument();
  });
});
