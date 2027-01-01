import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setMobileViewport } from '../../setup';
import { ANNOUNCEMENT_ID, apiError, en, report, renderScreen } from './fixtures';

/**
 * The read report (`contracts/admin-ui.md` §3.4; US3 — task T071).
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { get: (...args: unknown[]) => getSpy(...args), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const { StaffAnnouncementReportPage } = await import(
  '../../../../packages/modules/staff_announcements/src/admin/pages/StaffAnnouncementReportPage'
);

const API = `/api/v1/admin/staff-announcements/${ANNOUNCEMENT_ID}/report`;

let answer = report();

beforeEach(() => {
  setMobileViewport(false);
  answer = report();
  getSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path.startsWith(API)) {
      const filter = new URL(path, 'http://x').searchParams.get('filter');
      return Promise.resolve(
        filter === 'outstanding' ? { ...answer, rows: answer.rows.filter((row) => row.state === 'not_read') } : answer,
      );
    }
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

function renderReport() {
  return renderScreen(<StaffAnnouncementReportPage />, {
    path: `/staff-announcements/${ANNOUNCEMENT_ID}/report`,
    pattern: '/staff-announcements/:id/report',
  });
}

const tile = (label: string): string | null | undefined =>
  screen.getByText(label, { selector: 'dt' }).closest('div')?.querySelector('dd')?.textContent;

describe('StaffAnnouncementReportPage', () => {
  it('shows the totals as tiles, Acknowledged included when it is required', async () => {
    renderReport();
    await screen.findByRole('heading', { name: new RegExp('New price policy') });
    expect(tile(en('report.totals.recipients'))).toBe('4');
    expect(tile(en('report.totals.read'))).toBe('2');
    expect(tile(en('report.totals.acknowledged'))).toBe('1');
    expect(tile(en('report.totals.outstanding'))).toBe('1');
    expect(tile(en('report.totals.noLongerActive'))).toBe('2');
  });

  it('leaves Acknowledged out, tile and column, when it is not required', async () => {
    answer = report({
      announcement: { ...report().announcement, requiresAcknowledgement: false },
      totals: { recipients: 4, read: 2, acknowledged: null, outstanding: 1, noLongerActive: 1 },
    });
    renderReport();
    await screen.findByRole('heading', { name: new RegExp('New price policy') });
    expect(screen.queryByText(en('report.totals.acknowledged'), { selector: 'dt' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: en('report.column.acknowledged') })).toBeNull();
  });

  it('lists every recipient with state, role at publication and dates; the deactivated one marked no longer active', async () => {
    renderReport();
    const ewa = within((await screen.findByText('Ewa Kowal')).closest('tr') as HTMLElement);
    expect(ewa.getByText(en('report.state.acknowledged'))).toBeInTheDocument();
    expect(ewa.getByText('Sales representative')).toBeInTheDocument();
    const piotr = within(screen.getByText('Piotr Gone').closest('tr') as HTMLElement);
    expect(piotr.getByText(en('report.state.read_not_acknowledged'))).toBeInTheDocument();
    expect(piotr.getByText(en('report.noLongerActive'))).toBeInTheDocument();
    const jan = within(screen.getByText('Jan Nowak').closest('tr') as HTMLElement);
    expect(jan.getByText(en('report.state.not_read'))).toBeInTheDocument();
    expect(jan.queryByText(en('report.noLongerActive'))).toBeNull();
  });

  it('shows the role at publication on the phone card too (review B3)', async () => {
    setMobileViewport(true);
    renderReport();
    const card = (await screen.findByText('Ewa Kowal')).closest('.b2b-responsive-card') as HTMLElement;
    expect(card).not.toBeNull();
    expect(within(card).getByText('Sales representative')).toBeInTheDocument();
    expect(card.textContent).toContain(`${en('report.column.role')}: `);
  });

  it('shows an erased row as "Former staff member", without dates', async () => {
    renderReport();
    const cells = await screen.findAllByText(en('report.formerName'));
    const row = cells[0]?.closest('tr') as HTMLElement;
    expect(within(row).getByText(en('report.noLongerActive'))).toBeInTheDocument();
    expect(within(row).queryByText(/2026/)).toBeNull();
  });

  it('narrows to the outstanding with one click, through the server', async () => {
    const user = userEvent.setup();
    renderReport();
    await screen.findByText('Ewa Kowal');
    await user.click(screen.getByRole('tab', { name: en('report.filter.outstanding') }));
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(`${API}?filter=outstanding`));
    await waitFor(() => expect(screen.queryByText('Ewa Kowal')).toBeNull());
    expect(screen.getByText('Jan Nowak')).toBeInTheDocument();
    // The totals cover every row whatever the filter (FR-014).
    expect(tile(en('report.totals.recipients'))).toBe('4');
  });

  it('marks a withdrawn announcement’s report "Withdrawn — frozen"', async () => {
    answer = report({ announcement: { ...report().announcement, status: 'withdrawn', withdrawnAt: '2026-12-13T10:00:00.000Z' } });
    renderReport();
    expect(await screen.findByText(en('report.withdrawnFrozen'))).toBeInTheDocument();
  });

  it('shows the refusal on 403, and "not available" on 404 — never the raw server text', async () => {
    getSpy.mockImplementation(() => Promise.reject(apiError(403, 'FORBIDDEN')));
    const first = renderReport();
    expect(await screen.findByText(en('failure.forbidden'))).toBeInTheDocument();
    expect(screen.queryByText(/raw server message/)).toBeNull();
    first.unmount();
    getSpy.mockImplementation(() => Promise.reject(apiError(404, 'NOT_FOUND')));
    renderReport();
    expect(await screen.findByText(en('failure.notFound'))).toBeInTheDocument();
  });
});
