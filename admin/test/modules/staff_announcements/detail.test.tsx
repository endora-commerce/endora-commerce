import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ANNOUNCEMENT_ID, ME_ID, MANAGE, SALES_ROLE_ID, apiError, audienceOptions, detail, en, renderScreen } from './fixtures';

/**
 * A published or withdrawn announcement, read-only (`contracts/admin-ui.md`
 * §3.3; US6 — task T072), and the status switch on `/staff-announcements/:id`.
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

const { StaffAnnouncementPage } = await import('../../../../packages/modules/staff_announcements/src/admin/pages/StaffAnnouncementPage');

const API = '/api/v1/admin/staff-announcements';

const PUBLISHED = detail({
  status: 'published',
  requiresAcknowledgement: true,
  audience: [{ kind: 'role', refId: SALES_ROLE_ID, labelSnapshot: 'Sales representative' }],
  recipientCount: 4,
  publishedAt: '2026-12-11T10:00:00.000Z',
  publishedBy: { id: ME_ID, name: 'Ada Min' },
  version: 4,
});

let current = PUBLISHED;

beforeEach(() => {
  current = PUBLISHED;
  getSpy.mockReset();
  postSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path === `${API}/${ANNOUNCEMENT_ID}`) return Promise.resolve(current);
    if (path === `${API}/audience-options`) return Promise.resolve(audienceOptions());
    if (path === `${API}/form-defaults`) return Promise.resolve({ requiresAcknowledgement: false });
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

function renderPage(permissions: readonly string[] = [MANAGE]) {
  return renderScreen(<StaffAnnouncementPage />, {
    permissions,
    path: `/staff-announcements/${ANNOUNCEMENT_ID}`,
    pattern: '/staff-announcements/:id',
  });
}

describe('StaffAnnouncementPage — published and withdrawn', () => {
  it('shows a published announcement read-only: body, recipients by their snapshotted names, acknowledgement, author, dates', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'New price policy', level: 1 })).toBeInTheDocument();
    expect(screen.getByText('From Monday the price lists change.')).toBeInTheDocument();
    expect(screen.getByText('Sales representative')).toBeInTheDocument();
    expect(screen.getByText(en('detail.acknowledgement.required'))).toBeInTheDocument();
    expect(screen.getAllByText('Ada Min').length).toBeGreaterThan(0);
    expect(screen.getByText(en('status.published'))).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: en('editor.saveDraft') })).toBeNull();
  });

  it('offers no delete control (FR-018)', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'New price policy', level: 1 });
    expect(screen.queryByRole('button', { name: en('editor.delete') })).toBeNull();
    expect(screen.queryByRole('button', { name: /delete/i })).toBeNull();
  });

  it('links to the report for a holder of report access', async () => {
    renderPage();
    expect(await screen.findByRole('link', { name: en('detail.viewReport') })).toHaveAttribute(
      'href',
      `/staff-announcements/${ANNOUNCEMENT_ID}/report`,
    );
  });

  it('withdraws only after a confirmation, and then shows the withdrawn notice', async () => {
    const user = userEvent.setup();
    postSpy.mockResolvedValue({ ...PUBLISHED, status: 'withdrawn', withdrawnAt: '2026-12-13T10:00:00.000Z', withdrawnBy: { id: ME_ID, name: 'Ada Min' } });
    renderPage();
    await user.click(await screen.findByRole('button', { name: en('detail.withdraw') }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(en('detail.withdrawConfirm.body'))).toBeInTheDocument();
    expect(postSpy).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: en('detail.withdrawConfirm.confirm') }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith(`${API}/${ANNOUNCEMENT_ID}/withdraw`, {}));
    expect(await screen.findByText(en('detail.withdrawnNotice'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en('detail.withdraw') })).toBeNull();
  });

  it('keeps the dialog and says why when the withdrawal is refused — never the raw text', async () => {
    const user = userEvent.setup();
    postSpy.mockRejectedValue(apiError(409, 'STAFF_ANNOUNCEMENT_NOT_PUBLISHED'));
    renderPage();
    await user.click(await screen.findByRole('button', { name: en('detail.withdraw') }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en('detail.withdrawConfirm.confirm') }));
    expect(await screen.findByText(en('errors.STAFF_ANNOUNCEMENT_NOT_PUBLISHED'))).toBeInTheDocument();
    expect(screen.queryByText(/raw server message/)).toBeNull();
  });

  it('shows a withdrawn announcement with its notice, the report link, and no Withdraw', async () => {
    current = { ...PUBLISHED, status: 'withdrawn', withdrawnAt: '2026-12-13T10:00:00.000Z', withdrawnBy: { id: ME_ID, name: 'Ada Min' } };
    renderPage();
    expect(await screen.findByText(en('detail.withdrawnNotice'))).toBeInTheDocument();
    expect(screen.getByText(en('status.withdrawn'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en('detail.withdraw') })).toBeNull();
    expect(screen.getByRole('link', { name: en('detail.viewReport') })).toBeInTheDocument();
  });

  it('opens the editor for a draft', async () => {
    current = detail();
    renderPage();
    expect(await screen.findByRole('textbox', { name: new RegExp(en('field.title')) })).toHaveValue('New price policy');
    expect(screen.queryByRole('button', { name: en('detail.withdraw') })).toBeNull();
  });

  it('says the announcement does not exist on a 404', async () => {
    getSpy.mockImplementation(() => Promise.reject(apiError(404, 'NOT_FOUND')));
    renderPage();
    expect(await screen.findByText(en('failure.notFound'))).toBeInTheDocument();
  });
});
