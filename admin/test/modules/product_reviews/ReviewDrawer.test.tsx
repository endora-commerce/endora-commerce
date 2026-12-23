import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setMobileViewport } from '../../setup';
import { ACCOUNT_ID, MODERATE, ORDER_ID, PRODUCT_ID, READ, REVIEW_A, apiError, detail, en, renderReviews, row } from './fixtures';

/**
 * The review drawer (`specs/215-product-reviews/` T055; FR-021, FR-027; contracts/admin-surfaces.md §2):
 * the facts of one review — the verification rules of PR B4 included — the reports by reason, the
 * shop's answer, and for a moderator the actions, each naming the version the drawer read; a version
 * conflict says the review changed and reads it again.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const putSpy = vi.fn();
const deleteSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: (...args: unknown[]) => putSpy(...args),
      patch: vi.fn(),
      delete: (...args: unknown[]) => deleteSpy(...args),
    },
  };
});

const { ReviewDrawer } = await import('../../../../packages/modules/product_reviews/src/admin/components/ReviewDrawer');

const API = '/api/v1/admin/product-reviews';
let current = detail();
const onChanged = vi.fn();
const onClose = vi.fn();

beforeEach(() => {
  setMobileViewport(false);
  for (const spy of [getSpy, postSpy, putSpy, deleteSpy, onChanged, onClose]) spy.mockReset();
  current = detail();
  getSpy.mockImplementation((path: string) =>
    path === `${API}/${REVIEW_A}` ? Promise.resolve({ data: current }) : Promise.reject(new Error(`unexpected GET ${path}`)),
  );
});

function mount(options: { permissions?: readonly string[] } = {}): void {
  renderReviews(
    <ReviewDrawer
      reviewId={REVIEW_A}
      canModerate={(options.permissions ?? MODERATE).includes('product_reviews:moderate')}
      channelName={(id): string => (id === row().salesChannelId ? 'Retail PL' : id)}
      onClose={onClose}
      onChanged={onChanged}
    />,
    { permissions: options.permissions ?? MODERATE },
  );
}

const drawer = async (): Promise<HTMLElement> => screen.findByRole('dialog', { name: new RegExp(en('detail.title')) });

describe('ReviewDrawer — what it shows', () => {
  it('shows the review, its product, channel, language, author, customer and the verifying order as a link', async () => {
    mount();
    const view = await drawer();
    expect(await within(view).findByText('Sturdy chair')).toBeTruthy();
    expect(within(view).getByText('Comfortable and well made.')).toBeTruthy();
    expect(within(view).getByRole('img', { name: en('rating.label', { rating: 4 }) })).toBeTruthy();
    expect(within(view).getByRole('link', { name: 'Oak chair' }).getAttribute('href')).toBe(`/catalog/products/${PRODUCT_ID}`);
    expect(within(view).getByText('Retail PL')).toBeTruthy();
    expect(within(view).getByText('pl')).toBeTruthy();
    expect(within(view).getByRole('link', { name: 'Anna Kowalska' }).getAttribute('href')).toBe(`/customers/${ACCOUNT_ID}`);
    expect(within(view).getByText(en('verification.order'))).toBeTruthy();
    expect(within(view).getByRole('link', { name: en('verification.openOrder') }).getAttribute('href')).toBe(`/orders/${ORDER_ID}`);
  });

  it('names a verified purchase without a link when the API withholds the order', async () => {
    current = detail({ verifiedOrderId: null });
    mount();
    const view = await drawer();
    expect(await within(view).findByText(en('verification.order'))).toBeTruthy();
    expect(within(view).queryByRole('link', { name: en('verification.openOrder') })).toBeNull();
  });

  it('shows an unconfirmed storefront review as "not confirmed" and its last check only — no reason, no order', async () => {
    current = detail({ verification: 'none', verificationBasis: null, verifiedOrderId: null, verifiedCheckedAt: '2026-12-22T09:30:00.000Z' });
    mount();
    const view = await drawer();
    expect(await within(view).findByText(en('verification.notConfirmed'))).toBeTruthy();
    expect(within(view).getByText(/^Last checked /)).toBeTruthy();
    expect(within(view).queryByText(en('verification.order'))).toBeNull();
    expect(within(view).queryByRole('link', { name: en('verification.openOrder') })).toBeNull();
    expect(within(view).queryByText(/refund|cancel|return|revoked/i)).toBeNull();
  });

  it('says that a purchase confirmed before is not confirmed any more — still no reason, no order', async () => {
    current = detail({ verification: 'none', verificationBasis: null, verifiedOrderId: null, verificationLost: true });
    mount();
    const view = await drawer();
    expect(await within(view).findByText('No longer confirmed')).toBeTruthy();
    expect(within(view).queryByText(en('verification.notConfirmed'))).toBeNull();
    expect(within(view).getByText(/^Last checked /)).toBeTruthy();
    expect(within(view).queryByRole('link', { name: en('verification.openOrder') })).toBeNull();
    expect(within(view).queryByText(/refund|cancel|return|revoked/i)).toBeNull();
  });

  it('shows an imported review as verified by the previous shop, and its source', async () => {
    current = detail({ source: 'import', verification: 'source', verificationBasis: 'source', verifiedOrderId: null, externalSource: 'Old shop' });
    mount();
    const view = await drawer();
    expect(await within(view).findByText(en('verification.source'))).toBeTruthy();
    expect(within(view).getByText('Old shop')).toBeTruthy();
    expect(within(view).queryByText(/^Last checked /)).toBeNull();
  });

  it('says the shop edited the text, why and when', async () => {
    current = detail({ redactedAt: '2026-12-22T09:30:00.000Z', redactionReason: 'personal_data', editedByShop: true });
    mount();
    const view = await drawer();
    expect(await within(view).findByText(en('detail.edited'))).toBeTruthy();
    expect(within(view).getByText(new RegExp(`^${en('redactionReason.personal_data')}, `))).toBeTruthy();
  });

  it('counts the open abuse reports by reason and never says who reported', async () => {
    current = detail({
      openReportCount: 3,
      reports: [
        { id: '00000000-0000-4000-8000-0000000f0001', reason: 'spam', status: 'open', createdAt: '2026-12-21T10:00:00.000Z' },
        { id: '00000000-0000-4000-8000-0000000f0002', reason: 'spam', status: 'open', createdAt: '2026-12-21T11:00:00.000Z' },
        { id: '00000000-0000-4000-8000-0000000f0003', reason: 'offensive', status: 'open', createdAt: '2026-12-21T12:00:00.000Z' },
        { id: '00000000-0000-4000-8000-0000000f0004', reason: 'off_topic', status: 'dismissed', createdAt: '2026-12-20T12:00:00.000Z' },
      ],
    });
    mount();
    const view = await drawer();
    expect(await within(view).findByText(en('detail.reportsOpen', { count: 3 }))).toBeTruthy();
    expect(within(view).getByText(en('detail.reportCount', { reason: en('reportReason.spam'), count: 2 }))).toBeTruthy();
    expect(within(view).getByText(en('detail.reportCount', { reason: en('reportReason.offensive'), count: 1 }))).toBeTruthy();
    // A dismissed report is no longer counted.
    expect(within(view).queryByText(new RegExp(en('reportReason.off_topic')))).toBeNull();
  });

  it('says there are no reports once every report is dismissed', async () => {
    current = detail({
      openReportCount: 0,
      reports: [{ id: '00000000-0000-4000-8000-0000000f0004', reason: 'spam', status: 'dismissed', createdAt: '2026-12-20T12:00:00.000Z' }],
    });
    mount();
    const view = await drawer();
    expect(await within(view).findByText(en('detail.reportsNone'))).toBeTruthy();
  });

  it('offers nothing to do without product_reviews:moderate, and shows the answer read-only', async () => {
    current = detail({ reply: { body: 'Thank you!', repliedAt: '2026-12-21T10:00:00.000Z' } });
    mount({ permissions: READ });
    const view = await drawer();
    expect(await within(view).findByText('Thank you!')).toBeTruthy();
    expect(within(view).queryByRole('button', { name: en('action.approve') })).toBeNull();
    expect(within(view).queryByRole('button', { name: en('action.reject') })).toBeNull();
    expect(within(view).queryByRole('button', { name: en('action.more') })).toBeNull();
    expect(within(view).queryByRole('button', { name: en('reply.save') })).toBeNull();
  });

  it('closes by a button of its own, for a reader and for a moderator writing an answer', async () => {
    mount({ permissions: READ });
    const view = await drawer();
    await within(view).findByText('Sturdy chair');
    await userEvent.click(within(view).getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    cleanup();
    mount();
    const mine = await drawer();
    await userEvent.type(await within(mine).findByLabelText(new RegExp(en('reply.label'))), 'Thank you');
    await userEvent.click(within(mine).getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('says a failed load in words and reads again on request', async () => {
    getSpy.mockRejectedValueOnce(apiError(500, 'INTERNAL', 'Boom.'));
    mount();
    const view = await drawer();
    expect(await within(view).findByText('Boom.')).toBeTruthy();
    await userEvent.click(within(view).getByRole('button', { name: 'Retry' }));
    expect(await within(view).findByText('Sturdy chair')).toBeTruthy();
  });
});

describe('ReviewDrawer — actions (FR-021, FR-094)', () => {
  it('approves with the version it read, says so, reads again and tells the list', async () => {
    postSpy.mockResolvedValue({ data: row({ status: 'approved', version: 4 }) });
    mount();
    const view = await drawer();
    await userEvent.click(await within(view).findByRole('button', { name: en('action.approve') }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith(`${API}/${REVIEW_A}/approve`, { expectedVersion: 3 }));
    expect(await within(view).findByText(en('action.approved'))).toBeTruthy();
    expect(onChanged).toHaveBeenCalled();
  });

  it('on a version conflict says the review changed, reads it again and tells the list', async () => {
    postSpy.mockRejectedValue(apiError(409, 'VERSION_CONFLICT', 'Stale.'));
    mount();
    const view = await drawer();
    await userEvent.click(await within(view).findByRole('button', { name: en('action.approve') }));
    expect(await within(view).findByText(en('conflict.single'))).toBeTruthy();
    expect(within(view).queryByText('Stale.')).toBeNull();
    expect(getSpy.mock.calls.filter(([path]) => path === `${API}/${REVIEW_A}`).length).toBe(2);
    expect(onChanged).toHaveBeenCalled();
  });

  it('rejects with a reason and the version it read', async () => {
    postSpy.mockResolvedValue({ data: row({ status: 'rejected', version: 4 }) });
    mount();
    const view = await drawer();
    await userEvent.click(await within(view).findByRole('button', { name: en('action.reject') }));
    const dialog = await screen.findByRole('dialog', { name: en('reject.title') });
    await userEvent.selectOptions(within(dialog).getByLabelText(new RegExp(en('reject.reason'))), 'spam');
    await userEvent.click(within(dialog).getByRole('button', { name: en('reject.submit') }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith(`${API}/${REVIEW_A}/reject`, { expectedVersion: 3, reason: 'spam' }));
  });

  it('a conflict while rejecting closes the dialog and says the review changed', async () => {
    postSpy.mockRejectedValue(apiError(409, 'VERSION_CONFLICT', 'Stale.'));
    mount();
    const view = await drawer();
    await userEvent.click(await within(view).findByRole('button', { name: en('action.reject') }));
    const dialog = await screen.findByRole('dialog', { name: en('reject.title') });
    await userEvent.selectOptions(within(dialog).getByLabelText(new RegExp(en('reject.reason'))), 'spam');
    await userEvent.click(within(dialog).getByRole('button', { name: en('reject.submit') }));
    expect(await within(view).findByText(en('conflict.single'))).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: en('reject.title') })).toBeNull());
  });

  it('replaces the text only after a confirmation, sending the changed fields and no rating', async () => {
    putSpy.mockResolvedValue({ data: row({ version: 4 }) });
    mount();
    const view = await drawer();
    await userEvent.click(await within(view).findByRole('button', { name: en('action.more') }));
    await userEvent.click(await screen.findByRole('menuitem', { name: en('action.edit') }));
    const dialog = await screen.findByRole('dialog', { name: en('redact.title') });
    expect(within(dialog).getByText(en('redact.ratingFixed'))).toBeTruthy();
    expect(within(dialog).queryByLabelText(/rating/i)).toBeNull();
    const body = within(dialog).getByLabelText(new RegExp(`^${en('redact.body')}`));
    await userEvent.clear(body);
    await userEvent.type(body, 'Comfortable.');
    await userEvent.selectOptions(within(dialog).getByLabelText(new RegExp(en('redact.reason'))), 'personal_data');
    await userEvent.click(within(dialog).getByRole('button', { name: en('redact.submit') }));
    const confirm = await screen.findByRole('dialog', { name: en('redact.confirmTitle') });
    expect(within(confirm).getByText(en('redact.confirmMessage'))).toBeTruthy();
    expect(putSpy).not.toHaveBeenCalled();
    await userEvent.click(within(confirm).getByRole('button', { name: en('redact.submit') }));
    await waitFor(() =>
      expect(putSpy).toHaveBeenCalledWith(`${API}/${REVIEW_A}/content`, { expectedVersion: 3, body: 'Comfortable.', reason: 'personal_data' }),
    );
  });

  it('saves and removes the shop’s answer', async () => {
    current = detail({ reply: { body: 'Thanks.', repliedAt: '2026-12-21T10:00:00.000Z' } });
    putSpy.mockResolvedValue({ data: row() });
    deleteSpy.mockResolvedValue({ data: row() });
    mount();
    const view = await drawer();
    const field = await within(view).findByLabelText(new RegExp(en('reply.label')));
    await userEvent.clear(field);
    await userEvent.click(within(view).getByRole('button', { name: en('reply.save') }));
    expect(within(view).getByText(en('reply.required'))).toBeTruthy();
    expect(putSpy).not.toHaveBeenCalled();
    await userEvent.type(field, 'Thank you for the review.');
    await userEvent.click(within(view).getByRole('button', { name: en('reply.save') }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledWith(`${API}/${REVIEW_A}/reply`, { body: 'Thank you for the review.' }));
    await userEvent.click(within(view).getByRole('button', { name: en('reply.remove') }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(`${API}/${REVIEW_A}/reply`));
  });

  it('keeps an answer being written through another action and through a version conflict', async () => {
    postSpy.mockResolvedValueOnce({ data: row() }).mockRejectedValueOnce(apiError(409, 'VERSION_CONFLICT'));
    mount();
    const view = await drawer();
    const answer = (): HTMLTextAreaElement => within(view).getByLabelText(new RegExp(en('reply.label'))) as HTMLTextAreaElement;
    await within(view).findByLabelText(new RegExp(en('reply.label')));
    await userEvent.type(answer(), 'Thank you, Anna');
    await userEvent.click(within(view).getByRole('button', { name: en('action.approve') }));
    expect(await within(view).findByText(en('action.approved'))).toBeTruthy();
    expect(answer().value).toBe('Thank you, Anna');
    await userEvent.click(within(view).getByRole('button', { name: en('action.approve') }));
    expect(await within(view).findByText(en('conflict.single'))).toBeTruthy();
    expect(answer().value).toBe('Thank you, Anna');
  });

  it('dismisses open reports after a confirmation; offers it only when a report is open', async () => {
    current = detail({
      openReportCount: 1,
      reports: [{ id: '00000000-0000-4000-8000-0000000f0001', reason: 'spam', status: 'open', createdAt: '2026-12-21T10:00:00.000Z' }],
    });
    postSpy.mockResolvedValue({ data: row() });
    mount();
    const view = await drawer();
    await userEvent.click(await within(view).findByRole('button', { name: en('action.more') }));
    await userEvent.click(await screen.findByRole('menuitem', { name: en('action.dismissReports') }));
    const confirm = await screen.findByRole('dialog', { name: en('confirmDismiss.title') });
    await userEvent.click(within(confirm).getByRole('button', { name: en('action.dismissReports') }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith(`${API}/${REVIEW_A}/reports/dismiss`, {}));
  });

  it('deletes after a destructive confirmation, then closes and tells the list', async () => {
    deleteSpy.mockResolvedValue(undefined);
    mount();
    const view = await drawer();
    await userEvent.click(await within(view).findByRole('button', { name: en('action.more') }));
    expect(screen.queryByRole('menuitem', { name: en('action.dismissReports') })).toBeNull();
    await userEvent.click(await screen.findByRole('menuitem', { name: en('action.delete') }));
    const confirm = await screen.findByRole('dialog', { name: en('confirmDelete.title') });
    await userEvent.click(within(confirm).getByRole('button', { name: en('confirmDelete.confirm') }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(`${API}/${REVIEW_A}`));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onChanged).toHaveBeenCalled();
  });
});
