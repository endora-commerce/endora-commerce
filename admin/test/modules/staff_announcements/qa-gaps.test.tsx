import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ANNOUNCEMENT_ID, MANAGE, apiError, audienceOptions, detail, en, opened, renderScreen, report } from './fixtures';

/**
 * QA gaps of the admin UI (spec 212, checkpoint B): what the per-screen files
 * do not pin — the report link without report access, a double-clicked
 * acknowledgement, the acknowledgement's non-contract failures, an injection
 * attempt through the whole recipient page, the report's empty / error states
 * and the totals' arithmetic (FR-014).
 */

const getSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { MyAnnouncementPage } = await import('../../../../packages/modules/staff_announcements/src/admin/pages/MyAnnouncementPage');
const { StaffAnnouncementPage } = await import('../../../../packages/modules/staff_announcements/src/admin/pages/StaffAnnouncementPage');
const { StaffAnnouncementReportPage } = await import(
  '../../../../packages/modules/staff_announcements/src/admin/pages/StaffAnnouncementReportPage'
);

const OPEN = `/api/v1/admin/my-announcements/${ANNOUNCEMENT_ID}/open`;
const ACK = `/api/v1/admin/my-announcements/${ANNOUNCEMENT_ID}/acknowledge`;
const API = '/api/v1/admin/staff-announcements';

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
});

function renderMine(strict = false) {
  const page = <MyAnnouncementPage />;
  return renderScreen(strict ? <StrictMode>{page}</StrictMode> : page, {
    permissions: [],
    path: `/my-announcements/${ANNOUNCEMENT_ID}`,
    pattern: '/my-announcements/:id',
  });
}

function renderReport() {
  return renderScreen(<StaffAnnouncementReportPage />, {
    path: `/staff-announcements/${ANNOUNCEMENT_ID}/report`,
    pattern: '/staff-announcements/:id/report',
  });
}

describe('MyAnnouncementPage — acknowledgement robustness', () => {
  it('sends one acknowledgement for a double click', async () => {
    const user = userEvent.setup();
    let release: (value: unknown) => void = () => {};
    postSpy.mockImplementation((path: string) =>
      path === OPEN
        ? Promise.resolve(opened())
        : new Promise((resolve) => {
            release = resolve;
          }),
    );
    renderMine(true);
    const button = await screen.findByRole('button', { name: en('announcement.acknowledge') });
    await user.dblClick(button);
    release({ firstReadAt: '2026-12-12T08:00:00.000Z', acknowledgedAt: '2026-12-12T08:05:00.000Z' });
    await screen.findByText(new RegExp(en('announcement.acknowledgedOn', { date: '' }).trim()));
    expect(postSpy.mock.calls.filter((call) => call[0] === ACK)).toHaveLength(1);
    expect(postSpy.mock.calls.filter((call) => call[0] === OPEN)).toHaveLength(1);
  });

  it('maps an unexpected failure to friendly copy, keeps the button for another try, and shows no code or stack', async () => {
    const user = userEvent.setup();
    postSpy.mockImplementation((path: string) =>
      path === OPEN ? Promise.resolve(opened()) : Promise.reject(apiError(500, 'INTERNAL_ERROR')),
    );
    renderMine();
    await user.click(await screen.findByRole('button', { name: en('announcement.acknowledge') }));
    expect(await screen.findByRole('alert')).toHaveTextContent(en('announcement.error.acknowledge'));
    expect(screen.queryByText(/raw server message|INTERNAL_ERROR|STAFF_ANNOUNCEMENT_/)).toBeNull();
    expect(screen.getByRole('button', { name: en('announcement.acknowledge') })).toBeEnabled();
  });

  it('turns a 404 on acknowledging (withdrawn and gone, or erased) into the one "not available" state', async () => {
    const user = userEvent.setup();
    postSpy.mockImplementation((path: string) =>
      path === OPEN ? Promise.resolve(opened()) : Promise.reject(apiError(404, 'NOT_FOUND')),
    );
    renderMine();
    await user.click(await screen.findByRole('button', { name: en('announcement.acknowledge') }));
    expect(await screen.findByText(en('announcement.notAvailable.title'))).toBeInTheDocument();
    expect(screen.queryByText('New price policy')).toBeNull();
  });

  it('renders a hostile body as text only: no element, no script link, safe links safe', async () => {
    postSpy.mockResolvedValue(
      opened({
        requiresAcknowledgement: false,
        body: '<img src=x onerror="alert(1)">\n\njavascript:alert(1) [x](javascript:alert(2)) see https://example.com/a and <a href="javascript:alert(3)">y</a>',
      }),
    );
    const { container } = renderMine();
    await screen.findByRole('heading', { name: 'New price policy' });
    expect(container.querySelector('img')).toBeNull();
    const links = [...container.querySelectorAll('a[target="_blank"]')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.com/a']);
    expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer');
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(container.querySelector('a[href^="javascript:" i]')).toBeNull();
  });
});

describe('StaffAnnouncementPage — report link follows report access', () => {
  it('hides the report link from someone without report access', async () => {
    getSpy.mockImplementation((path: string) => {
      if (path === `${API}/${ANNOUNCEMENT_ID}`) {
        return Promise.resolve(
          detail({ status: 'published', recipientCount: 4, publishedAt: '2026-12-11T10:00:00.000Z', audience: [] }),
        );
      }
      if (path === `${API}/audience-options`) return Promise.resolve(audienceOptions());
      return Promise.reject(new Error(`unexpected GET ${path}`));
    });
    renderScreen(<StaffAnnouncementPage />, {
      permissions: ['orders:read'],
      path: `/staff-announcements/${ANNOUNCEMENT_ID}`,
      pattern: '/staff-announcements/:id',
    });
    await screen.findByRole('heading', { name: 'New price policy' });
    expect(screen.queryByRole('link', { name: en('detail.viewReport') })).toBeNull();
  });

  it('shows the report link for the manage code (control)', async () => {
    getSpy.mockImplementation((path: string) =>
      path === `${API}/${ANNOUNCEMENT_ID}`
        ? Promise.resolve(detail({ status: 'published', recipientCount: 4, publishedAt: '2026-12-11T10:00:00.000Z', audience: [] }))
        : Promise.resolve(audienceOptions()),
    );
    renderScreen(<StaffAnnouncementPage />, {
      permissions: [MANAGE],
      path: `/staff-announcements/${ANNOUNCEMENT_ID}`,
      pattern: '/staff-announcements/:id',
    });
    expect(await screen.findByRole('link', { name: en('detail.viewReport') })).toBeInTheDocument();
  });
});

describe('StaffAnnouncementReportPage — states and arithmetic', () => {
  it('without acknowledgement, read + outstanding + no longer active = recipients (FR-014)', async () => {
    const base = report();
    // 5 recipients: 2 read, 1 outstanding, 2 no longer active (one of them erased).
    const answer = report({
      announcement: { ...base.announcement, requiresAcknowledgement: false },
      totals: { recipients: 5, read: 2, acknowledged: null, outstanding: 1, noLongerActive: 2 },
    });
    getSpy.mockResolvedValue(answer);
    renderReport();
    await screen.findByRole('heading', { name: /New price policy/ });
    const value = (label: string): number =>
      Number(screen.getByText(label, { selector: 'dt' }).closest('div')?.querySelector('dd')?.textContent);
    expect(
      value(en('report.totals.read')) + value(en('report.totals.outstanding')) + value(en('report.totals.noLongerActive')),
    ).toBe(value(en('report.totals.recipients')));
  });

  it('with acknowledgement, acknowledged + outstanding + no longer active = recipients (FR-014)', async () => {
    const answer = report({ totals: { recipients: 4, read: 3, acknowledged: 1, outstanding: 2, noLongerActive: 1 } });
    getSpy.mockResolvedValue(answer);
    renderReport();
    await screen.findByRole('heading', { name: /New price policy/ });
    const value = (label: string): number =>
      Number(screen.getByText(label, { selector: 'dt' }).closest('div')?.querySelector('dd')?.textContent);
    expect(
      value(en('report.totals.acknowledged')) + value(en('report.totals.outstanding')) + value(en('report.totals.noLongerActive')),
    ).toBe(value(en('report.totals.recipients')));
  });

  it('says so when the announcement reached no one (zero recipients)', async () => {
    getSpy.mockResolvedValue(report({ totals: { recipients: 0, read: 0, acknowledged: 0, outstanding: 0, noLongerActive: 0 }, rows: [] }));
    renderReport();
    expect(await screen.findByText(en('report.empty.all'))).toBeInTheDocument();
  });

  it('shows a friendly error with a retry on a server failure, then recovers', async () => {
    const user = userEvent.setup();
    getSpy.mockRejectedValueOnce(apiError(500, 'INTERNAL_ERROR')).mockResolvedValue(report());
    renderReport();
    expect(await screen.findByText(en('report.error.load'))).toBeInTheDocument();
    expect(screen.queryByText(/raw server message|INTERNAL_ERROR/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => expect(screen.getByText('Ewa Kowal')).toBeInTheDocument());
  });

  it('shows a loading skeleton, not the table, while the report is on its way', () => {
    getSpy.mockImplementation(() => new Promise(() => {}));
    renderReport();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText(en('report.empty.all'))).toBeNull();
  });
});
