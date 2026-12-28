import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { INERT_SAVE_SESSION } from '@endora-commerce/admin-kit/lib';
import { setMobileViewport } from '../../setup';
import { ACCOUNT_ID, CHANNEL_ID, CHANNELS, PRODUCT_ID, REVIEW_A, apiError, en, page, renderReviews, row, summaries } from './fixtures';

/**
 * The two *Reviews* tabs (`specs/215-product-reviews/` T056; FR-026, FR-028): on the product editor the
 * ratings per writing channel — the rejected ones beside the approved, and an empty answer as a plain
 * empty state — above the product's reviews in every status; on the customer detail the reviews that
 * customer's account wrote. Their presence and absence with the module is `off-state.test.tsx`.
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

const { ProductReviewsTab } = await import('../../../../packages/modules/product_reviews/src/admin/zones/ProductReviewsTab');
const { CustomerReviewsTab } = await import('../../../../packages/modules/product_reviews/src/admin/zones/CustomerReviewsTab');

const API = '/api/v1/admin/product-reviews';
const SUMMARY = summaries([
  {
    salesChannelId: CHANNEL_ID,
    reviewCount: 4,
    averageRating: 4.25,
    distribution: [0, 0, 1, 1, 2],
    verifiedCount: 3,
    pendingCount: 2,
    rejectedDistribution: [5, 1, 0, 0, 0],
    oldestPendingAt: null,
  },
]);

let summaryAnswer: () => Promise<unknown> = () => Promise.resolve({ data: SUMMARY });
const listCalls = (): string[] => getSpy.mock.calls.map(([path]) => String(path)).filter((path) => path.startsWith(`${API}?`));
const summaryCalls = (): string[] => getSpy.mock.calls.map(([path]) => String(path)).filter((path) => path.startsWith(`${API}/summaries`));

beforeEach(() => {
  setMobileViewport(false);
  getSpy.mockReset();
  postSpy.mockReset();
  summaryAnswer = () => Promise.resolve({ data: SUMMARY });
  getSpy.mockImplementation((path: string) => {
    if (path.startsWith(`${API}/summaries`)) return summaryAnswer();
    if (path.startsWith(`${API}?`)) return Promise.resolve({ data: page([row({ status: 'approved' })]) });
    if (path.startsWith('/api/v1/admin/sales-channels')) return Promise.resolve(CHANNELS);
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

const productTab = (): ReturnType<typeof renderReviews> =>
  renderReviews(
    <ProductReviewsTab productId={PRODUCT_ID} productType="simple" scope={{ kind: 'global' } as never} saveSession={INERT_SAVE_SESSION} />,
  );

describe('ProductReviewsTab', () => {
  it('lists the product’s reviews in every status, without a product column', async () => {
    productTab();
    expect(await screen.findByText('Sturdy chair')).toBeTruthy();
    const query = new URLSearchParams(listCalls().at(-1)!.split('?')[1]);
    expect(query.get('productId')).toBe(PRODUCT_ID);
    expect(query.get('status')).toBe('all');
    expect(screen.getByRole('heading', { name: new RegExp(en('tab.productHeading')) })).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: en('list.col.product') })).toBeNull();
  });

  it('counts the ratings per channel, the rejected ones beside the approved (FR-028)', async () => {
    productTab();
    await waitFor(() => expect(summaryCalls()).toEqual([`${API}/summaries?productId=${PRODUCT_ID}`]));
    const channelRow = (await screen.findByText('Retail PL', { selector: 'td' })).closest('tr')!;
    const approved = channelRow.querySelector<HTMLElement>('[data-column="approved-ratings"]')!;
    const rejected = channelRow.querySelector<HTMLElement>('[data-column="rejected-ratings"]')!;
    // In words for a screen reader: a name on a plain span is not read.
    expect(within(approved).getByText(en('summary.distributionLabel', { counts: '0, 0, 1, 1, 2' }))).toBeTruthy();
    expect(within(rejected).getByText(en('summary.distributionLabel', { counts: '5, 1, 0, 0, 0' }))).toBeTruthy();
    // The average is its number; no star image announces a rounded one beside it.
    expect(screen.getByText('4.3')).toBeTruthy();
    expect(within(screen.getByText('4.3').closest('td')!).queryByRole('img')).toBeNull();
    expect(within(channelRow).getByText('4.3')).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: en('summary.col.rejectedRatings') })).toBeTruthy();
  });

  it('puts the verified and pending counts before the ratings, in a scroll area a keyboard reaches', async () => {
    productTab();
    await screen.findByText('Retail PL', { selector: 'td' });
    const scroller = screen.getByRole('region', { name: new RegExp(en('summary.title')) });
    expect(scroller.tabIndex).toBe(0);
    expect(within(scroller).getAllByRole('columnheader').map((header) => header.textContent)).toEqual(
      ['channel', 'approved', 'average', 'verified', 'pending', 'approvedRatings', 'rejectedRatings'].map((column) => en(`summary.col.${column}`)),
    );
  });

  it('keeps the counts of the last question when an earlier answer arrives later', async () => {
    let answerSlow: (value: unknown) => void = () => {};
    summaryAnswer = () => new Promise((resolve) => (answerSlow = resolve));
    postSpy.mockResolvedValue({ data: { succeeded: [REVIEW_A], failed: [] } });
    productTab();
    const tr = (await screen.findByText('Sturdy chair')).closest('tr')!;
    await waitFor(() => expect(summaryCalls()).toHaveLength(1));
    summaryAnswer = () => Promise.resolve({ data: SUMMARY });
    await userEvent.click(within(tr).getByRole('checkbox'));
    await userEvent.click(screen.getByRole('button', { name: en('bulk.approve') }));
    await screen.findByText('Retail PL', { selector: 'td' });
    answerSlow({ data: summaries([]) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('Retail PL', { selector: 'td' })).toBeTruthy();
  });

  it('shows an empty answer as a plain empty state, not as an error', async () => {
    summaryAnswer = () => Promise.resolve({ data: summaries([]) });
    productTab();
    expect(await screen.findByText(en('summary.empty.title'))).toBeTruthy();
    expect(screen.queryByText(en('summary.loadError'))).toBeNull();
    const section = screen.getByRole('heading', { name: new RegExp(en('summary.title')) }).closest('section')!;
    expect(within(section).queryByRole('alert')).toBeNull();
    expect(within(section).queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('says a failed summaries request in words and asks again on request', async () => {
    summaryAnswer = () => Promise.reject(apiError(500, 'INTERNAL', 'Summaries are down.'));
    productTab();
    expect(await screen.findByText('Summaries are down.')).toBeTruthy();
    summaryAnswer = () => Promise.resolve({ data: SUMMARY });
    const section = screen.getByRole('heading', { name: new RegExp(en('summary.title')) }).closest('section')!;
    await userEvent.click(within(section).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Retail PL', { selector: 'td' })).toBeTruthy();
  });

  it('counts again after a decision made in the tab', async () => {
    postSpy.mockResolvedValue({ data: { succeeded: [REVIEW_A], failed: [] } });
    productTab();
    const tr = (await screen.findByText('Sturdy chair')).closest('tr')!;
    await waitFor(() => expect(summaryCalls()).toHaveLength(1));
    await userEvent.click(within(tr).getByRole('checkbox'));
    await userEvent.click(screen.getByRole('button', { name: en('bulk.approve') }));
    await waitFor(() => expect(summaryCalls()).toHaveLength(2));
  });
});

describe('CustomerReviewsTab', () => {
  it('lists the reviews the customer’s account wrote, in every status', async () => {
    renderReviews(<CustomerReviewsTab customerId={ACCOUNT_ID} saveSession={INERT_SAVE_SESSION} />);
    expect(await screen.findByText('Sturdy chair')).toBeTruthy();
    const query = new URLSearchParams(listCalls().at(-1)!.split('?')[1]);
    expect(query.get('customerAccountId')).toBe(ACCOUNT_ID);
    expect(query.get('status')).toBe('all');
    expect(screen.getByRole('heading', { name: new RegExp(en('tab.customerHeading')) })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: en('list.col.product') })).toBeTruthy();
    expect(summaryCalls()).toEqual([]);
  });
});
