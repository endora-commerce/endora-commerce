import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ANNOUNCEMENT_ID, apiError, en, opened, renderScreen } from './fixtures';

/**
 * One announcement as its recipient reads it (`contracts/admin-ui.md` §3.6;
 * US2 — task T066). Opening it records the read (the API does); the
 * acknowledgement is offered only when asked for and not yet given.
 */

const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { get: vi.fn(), post: (...args: unknown[]) => postSpy(...args), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const { MyAnnouncementPage } = await import('../../../../packages/modules/staff_announcements/src/admin/pages/MyAnnouncementPage');

const OPEN = `/api/v1/admin/my-announcements/${ANNOUNCEMENT_ID}/open`;
const ACK = `/api/v1/admin/my-announcements/${ANNOUNCEMENT_ID}/acknowledge`;

function renderPage(strict = false) {
  const page = <MyAnnouncementPage />;
  return renderScreen(strict ? <StrictMode>{page}</StrictMode> : page, {
    permissions: [],
    path: `/my-announcements/${ANNOUNCEMENT_ID}`,
    pattern: '/my-announcements/:id',
  });
}

const opens = (): number => postSpy.mock.calls.filter((call) => call[0] === OPEN).length;

beforeEach(() => {
  postSpy.mockReset();
});

describe('MyAnnouncementPage', () => {
  it('opens the announcement once on mount — even under StrictMode — and shows its title, author, date and body', async () => {
    postSpy.mockResolvedValue(opened({ requiresAcknowledgement: false }));
    renderPage(true);
    expect(await screen.findByRole('heading', { name: 'New price policy' })).toBeInTheDocument();
    expect(screen.getByText('From Monday the price lists change.')).toBeInTheDocument();
    expect(screen.getByText(/Olga Boss/)).toBeInTheDocument();
    expect(opens()).toBe(1);
    expect(postSpy).toHaveBeenCalledWith(OPEN, {});
  });

  it('offers no "I have read it" when acknowledgement is not required (US2 AS-4)', async () => {
    postSpy.mockResolvedValue(opened({ requiresAcknowledgement: false }));
    renderPage();
    await screen.findByRole('heading', { name: 'New price policy' });
    expect(screen.queryByRole('button', { name: en('announcement.acknowledge') })).toBeNull();
  });

  it('offers "I have read it" when required and not given; after it, shows the date and hides the button (US2 AS-2, AS-3)', async () => {
    const user = userEvent.setup();
    postSpy.mockImplementation((path: string) =>
      path === OPEN
        ? Promise.resolve(opened())
        : Promise.resolve({ firstReadAt: '2026-12-12T08:00:00.000Z', acknowledgedAt: '2026-12-12T08:05:00.000Z' }),
    );
    renderPage();
    await user.click(await screen.findByRole('button', { name: en('announcement.acknowledge') }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith(ACK, {}));
    expect(await screen.findByText(new RegExp(en('announcement.acknowledgedOn', { date: '' }).trim()))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en('announcement.acknowledge') })).toBeNull();
    expect(opens()).toBe(1);
  });

  it('shows the acknowledgement date, and no button, when it was already given', async () => {
    postSpy.mockResolvedValue(opened({ acknowledgedAt: '2026-12-12T08:05:00.000Z' }));
    renderPage();
    await screen.findByRole('heading', { name: 'New price policy' });
    expect(screen.getByText(new RegExp(en('announcement.acknowledgedOn', { date: '' }).trim()))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en('announcement.acknowledge') })).toBeNull();
  });

  it('says "not available" on a 404 — one message whatever the reason, no raw text', async () => {
    postSpy.mockRejectedValue(apiError(404, 'NOT_FOUND'));
    renderPage();
    expect(await screen.findByText(en('announcement.notAvailable.title'))).toBeInTheDocument();
    expect(screen.queryByText(/raw server message/)).toBeNull();
    expect(screen.queryByRole('button', { name: en('announcement.acknowledge') })).toBeNull();
  });

  it('says it was withdrawn when acknowledging a withdrawn announcement (409), and the button disappears', async () => {
    const user = userEvent.setup();
    postSpy.mockImplementation((path: string) =>
      path === OPEN ? Promise.resolve(opened()) : Promise.reject(apiError(409, 'STAFF_ANNOUNCEMENT_WITHDRAWN')),
    );
    renderPage();
    await user.click(await screen.findByRole('button', { name: en('announcement.acknowledge') }));
    expect(await screen.findByText(en('errors.STAFF_ANNOUNCEMENT_WITHDRAWN'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en('announcement.acknowledge') })).toBeNull();
    expect(screen.queryByText(/raw server message/)).toBeNull();
  });

  it('shows a friendly error with a retry when the announcement cannot be loaded', async () => {
    const user = userEvent.setup();
    postSpy.mockRejectedValueOnce(new Error('network down')).mockResolvedValueOnce(opened({ requiresAcknowledgement: false }));
    renderPage();
    expect(await screen.findByText(en('announcement.error.load'))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByRole('heading', { name: 'New price policy' })).toBeInTheDocument();
  });
});
