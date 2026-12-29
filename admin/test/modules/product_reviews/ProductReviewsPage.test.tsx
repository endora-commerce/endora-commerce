import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setMobileViewport } from '../../setup';
import {
  CHANNELS,
  MODERATE,
  PRODUCT_ID,
  READ,
  REVIEW_A,
  REVIEW_B,
  REVIEW_C,
  apiError,
  detail,
  en,
  page,
  pl,
  renderReviews,
  row,
} from './fixtures';

/**
 * The moderation queue (`specs/215-product-reviews/` User Story 2, T055; FR-020 – FR-023, FR-094;
 * contracts/admin-surfaces.md §2; review S7): the *Pending* tab first, oldest first, with no rating
 * filter and no rating sort and the age of its oldest review; bulk reject withheld while a rating
 * filter or a rating sort is active on another tab; selection and bulk decisions that name the version
 * the list loaded, with a failure per row and a reload on a version conflict; write controls only for
 * `product_reviews:moderate`.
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

const { ProductReviewsPage } = await import('../../../../packages/modules/product_reviews/src/admin/pages/ProductReviewsPage');
const { ReportedReviewsPage } = await import('../../../../packages/modules/product_reviews/src/admin/pages/ReportedReviewsPage');

const API = '/api/v1/admin/product-reviews';
const ROWS = [
  row({ id: REVIEW_A, title: 'Sturdy chair', version: 3 }),
  row({ id: REVIEW_B, title: 'Wobbly legs', rating: 2, version: 5 }),
  row({ id: REVIEW_C, title: 'Fine', version: 1 }),
];

const listCalls = (): string[] =>
  getSpy.mock.calls.map(([path]) => String(path)).filter((path) => path.startsWith(`${API}?`));
const lastQuery = (): URLSearchParams => new URLSearchParams(listCalls().at(-1)!.split('?')[1] ?? '');

let listAnswer = (): unknown => ({ data: page(ROWS, { oldestPendingAt: new Date(Date.now() - 3 * 24 * 3600 * 1000 - 60_000).toISOString() }) });

beforeEach(() => {
  setMobileViewport(false);
  getSpy.mockReset();
  postSpy.mockReset();
  listAnswer = (): unknown => ({ data: page(ROWS, { oldestPendingAt: new Date(Date.now() - 3 * 24 * 3600 * 1000 - 60_000).toISOString() }) });
  getSpy.mockImplementation((path: string) => {
    if (path.startsWith(`${API}?`)) return Promise.resolve(listAnswer());
    if (path.startsWith('/api/v1/admin/sales-channels')) return Promise.resolve(CHANNELS);
    if (path.startsWith('/api/v1/admin/catalog/products')) {
      return Promise.resolve({ data: [{ id: PRODUCT_ID, sku: 'OAK-1', name: 'Oak chair', status: 'active' }] });
    }
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

describe('ProductReviewsPage — the pending queue (FR-020, review S7)', () => {
  it('opens on Pending, oldest first, and shows how long its oldest review has waited', async () => {
    renderReviews(<ProductReviewsPage />);
    expect(await screen.findByText('Sturdy chair')).toBeTruthy();
    expect(lastQuery().get('status')).toBe('pending');
    expect(lastQuery().get('sort')).toBe('oldest');
    expect(screen.getByRole('tab', { name: en('list.tab.pending') }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('oldest-pending').textContent).toBe(en('list.oldestPending', { age: '3 days ago' }));
  });

  it('offers no rating filter and no rating sort on Pending, and sends neither', async () => {
    renderReviews(<ProductReviewsPage />);
    await screen.findByText('Sturdy chair');
    expect(screen.queryByLabelText(en('list.filter.rating'))).toBeNull();
    const sort = screen.getByLabelText(en('list.filter.sort'));
    const offered = within(sort).getAllByRole('option').map((option) => option.textContent);
    expect(offered).toEqual([en('list.sort.oldest'), en('list.sort.newest'), en('list.sort.reports_desc')]);
    expect(offered).not.toContain(en('list.sort.rating_asc'));
    expect(lastQuery().has('rating')).toBe(false);
  });

  it('offers the rating filter and sorts on the other tabs, and sends what is chosen', async () => {
    renderReviews(<ProductReviewsPage />);
    await screen.findByText('Sturdy chair');
    await userEvent.click(screen.getByRole('tab', { name: en('list.tab.approved') }));
    await waitFor(() => expect(lastQuery().get('status')).toBe('approved'));
    expect(lastQuery().get('sort')).toBe('newest');
    await userEvent.selectOptions(screen.getByLabelText(en('list.filter.rating')), '2');
    await waitFor(() => expect(lastQuery().get('rating')).toBe('2'));
    await userEvent.selectOptions(screen.getByLabelText(en('list.filter.sort')), 'rating_asc');
    await waitFor(() => expect(lastQuery().get('sort')).toBe('rating_asc'));
    // Back on Pending, neither is sent.
    await userEvent.click(screen.getByRole('tab', { name: en('list.tab.pending') }));
    await waitFor(() => expect(lastQuery().get('status')).toBe('pending'));
    expect(lastQuery().has('rating')).toBe(false);
    expect(lastQuery().get('sort')).toBe('oldest');
  });

  it('filters by product with the product picker, and clears it like the other filters (#3055)', async () => {
    renderReviews(<ProductReviewsPage />);
    await screen.findByText('Sturdy chair');
    await userEvent.click(screen.getByRole('button', { name: 'More filters' }));
    await userEvent.click(screen.getByRole('combobox', { name: en('list.filter.product') }));
    await userEvent.click(await screen.findByRole('option', { name: /Oak chair/ }));
    await waitFor(() => expect(lastQuery().get('productId')).toBe(PRODUCT_ID));
    expect(lastQuery().get('status')).toBe('pending');
    expect(screen.getByRole('combobox', { name: en('list.filter.product') })).toHaveValue('Oak chair');
    // The filter says nothing about the rating, so both bulk decisions stay.
    await userEvent.click(screen.getByLabelText(en('list.selectAll')));
    expect(screen.getByRole('button', { name: en('bulk.approve') })).toBeEnabled();
    expect(screen.getByRole('button', { name: en('bulk.reject') })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
    await waitFor(() => expect(lastQuery().has('productId')).toBe(false));
  });

  it('offers no product filter to an operator who may not read the catalogue', async () => {
    renderReviews(<ProductReviewsPage />, { permissions: MODERATE });
    await screen.findByText('Sturdy chair');
    await userEvent.click(screen.getByRole('button', { name: 'More filters' }));
    expect(screen.getByLabelText(en('list.filter.channel'))).toBeTruthy();
    expect(screen.queryByLabelText(en('list.filter.product'))).toBeNull();
  });

  it('filters by search, reported, channel, language, verification and source', async () => {
    renderReviews(<ProductReviewsPage />);
    await screen.findByText('Sturdy chair');
    await userEvent.type(screen.getByLabelText(en('list.search.label')), 'oak');
    await waitFor(() => expect(lastQuery().get('q')).toBe('oak'));
    await userEvent.click(screen.getByLabelText(en('list.filter.reportedOnly')));
    await waitFor(() => expect(lastQuery().get('reported')).toBe('true'));
    await userEvent.click(screen.getByRole('button', { name: 'More filters' }));
    await userEvent.selectOptions(screen.getByLabelText(en('list.filter.channel')), CHANNELS.items[0]!.id);
    await waitFor(() => expect(lastQuery().get('salesChannelId')).toBe(CHANNELS.items[0]!.id));
    await userEvent.type(screen.getByLabelText(en('list.filter.language')), 'pl');
    await waitFor(() => expect(lastQuery().get('language')).toBe('pl'));
    await userEvent.selectOptions(screen.getByLabelText(en('list.filter.verification')), 'none');
    await waitFor(() => expect(lastQuery().get('verification')).toBe('none'));
    await userEvent.selectOptions(screen.getByLabelText(en('list.filter.source')), 'import');
    await waitFor(() => expect(lastQuery().get('source')).toBe('import'));
  });

  it('names the sales channel of each review', async () => {
    renderReviews(<ProductReviewsPage />);
    const first = (await screen.findByText('Sturdy chair')).closest('tr')!;
    await waitFor(() => expect(within(first).getByText('Retail PL')).toBeTruthy());
  });
});

describe('ProductReviewsPage — bulk decisions (FR-022, FR-094)', () => {
  async function selectRows(...titles: string[]): Promise<void> {
    for (const title of titles) {
      const tr = (await screen.findByText(title)).closest('tr')!;
      await userEvent.click(within(tr).getByRole('checkbox'));
    }
  }

  it('approves the selected rows only, each with the version the list loaded', async () => {
    postSpy.mockResolvedValue({ data: { succeeded: [REVIEW_A, REVIEW_C], failed: [] } });
    renderReviews(<ProductReviewsPage />);
    await selectRows('Sturdy chair', 'Fine');
    expect(screen.getByText(en('bulk.selected', { count: 2 }))).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: en('bulk.approve') }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    expect(postSpy).toHaveBeenCalledWith(`${API}/bulk-moderate`, {
      action: 'approve',
      ids: [
        { id: REVIEW_A, expectedVersion: 3 },
        { id: REVIEW_C, expectedVersion: 1 },
      ],
    });
    expect(await screen.findByText(en('bulk.done', { succeeded: 2, failed: 0 }))).toBeTruthy();
  });

  it('shows each failure on its row, and reloads the list after a version conflict so it is read again', async () => {
    postSpy.mockResolvedValue({
      data: {
        succeeded: [REVIEW_A],
        failed: [
          { id: REVIEW_B, code: 'VERSION_CONFLICT' },
          { id: REVIEW_C, code: 'PRODUCT_REVIEW_NOT_FOUND' },
        ],
      },
    });
    renderReviews(<ProductReviewsPage />);
    await selectRows('Sturdy chair', 'Wobbly legs', 'Fine');
    const before = listCalls().length;
    await userEvent.click(screen.getByRole('button', { name: en('bulk.approve') }));
    expect(await screen.findByText(en('failure.VERSION_CONFLICT'))).toBeTruthy();
    const b = screen.getByText('Wobbly legs').closest('tr')!;
    expect(within(b).getByText(en('failure.VERSION_CONFLICT'))).toBeTruthy();
    const c = screen.getByText('Fine').closest('tr')!;
    expect(within(c).getByText(en('failure.PRODUCT_REVIEW_NOT_FOUND'))).toBeTruthy();
    expect(screen.getByText(en('bulk.reloaded'))).toBeTruthy();
    expect(listCalls().length).toBeGreaterThan(before);
    // The selection is gone: a decision is made again on what was reloaded.
    expect(screen.queryByText(en('bulk.selected', { count: 3 }))).toBeNull();
  });

  it('rejects the selected rows only, with a required reason and a note for Other; no reason is about the rating', async () => {
    postSpy.mockResolvedValue({ data: { succeeded: [REVIEW_B], failed: [] } });
    renderReviews(<ProductReviewsPage />);
    await selectRows('Wobbly legs');
    await userEvent.click(screen.getByRole('button', { name: en('bulk.reject') }));
    const dialog = await screen.findByRole('dialog', { name: en('reject.titleBulk', { count: 1 }) });
    const reasons = within(within(dialog).getByLabelText(new RegExp(en('reject.reason')))).getAllByRole('option');
    expect(reasons.map((option) => option.textContent).join(' ')).not.toMatch(/rating|star/i);
    await userEvent.click(within(dialog).getByRole('button', { name: en('reject.submit') }));
    expect(within(dialog).getByText(en('reject.reasonRequired'))).toBeTruthy();
    await userEvent.selectOptions(within(dialog).getByLabelText(new RegExp(en('reject.reason'))), 'other');
    await userEvent.click(within(dialog).getByRole('button', { name: en('reject.submit') }));
    expect(within(dialog).getByText(en('reject.noteRequired'))).toBeTruthy();
    expect(postSpy).not.toHaveBeenCalled();
    await userEvent.type(within(dialog).getByLabelText(new RegExp(en('reject.note'))), 'Advertises another shop');
    await userEvent.click(within(dialog).getByRole('button', { name: en('reject.submit') }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(`${API}/bulk-moderate`, {
        action: 'reject',
        ids: [{ id: REVIEW_B, expectedVersion: 5 }],
        reason: 'other',
        internalNote: 'Advertises another shop',
      }),
    );
  });

  it('withholds both bulk decisions while a rating filter or a rating sort is active, and gives it back when both are cleared (review S7)', async () => {
    renderReviews(<ProductReviewsPage />);
    await screen.findByText('Sturdy chair');
    await userEvent.click(screen.getByRole('tab', { name: en('list.tab.all') }));
    await waitFor(() => expect(lastQuery().get('status')).toBe('all'));
    await selectRows('Sturdy chair');
    const reject = (): HTMLButtonElement => screen.getByRole('button', { name: en('bulk.reject') });
    const approve = (): HTMLButtonElement => screen.getByRole('button', { name: en('bulk.approve') });
    expect(reject().disabled).toBe(false);
    expect(screen.queryByText(en('bulk.decisionBlocked'))).toBeNull();

    await userEvent.selectOptions(screen.getByLabelText(en('list.filter.rating')), '1');
    await waitFor(() => expect(lastQuery().get('rating')).toBe('1'));
    await selectRows('Sturdy chair');
    expect(reject().disabled).toBe(true);
    expect(screen.getByText(en('bulk.decisionBlocked'))).toBeTruthy();
    expect(reject().getAttribute('aria-describedby')).toBe(screen.getByText(en('bulk.decisionBlocked')).id);
    expect(approve().disabled).toBe(true);
    expect(approve().getAttribute('aria-describedby')).toBe(reject().getAttribute('aria-describedby'));

    await userEvent.selectOptions(screen.getByLabelText(en('list.filter.rating')), '');
    await userEvent.selectOptions(screen.getByLabelText(en('list.filter.sort')), 'rating_desc');
    await waitFor(() => expect(lastQuery().get('sort')).toBe('rating_desc'));
    await selectRows('Sturdy chair');
    expect(reject().disabled).toBe(true);

    await userEvent.selectOptions(screen.getByLabelText(en('list.filter.sort')), 'newest');
    await waitFor(() => expect(lastQuery().get('sort')).toBe('newest'));
    await selectRows('Sturdy chair');
    expect(reject().disabled).toBe(false);
    expect(screen.queryByText(en('bulk.decisionBlocked'))).toBeNull();
  });

  it('offers no "select all matching": selecting every row selects the page', async () => {
    listAnswer = (): unknown => ({ data: page(ROWS, { total: 120, pageCount: 5 }) });
    postSpy.mockResolvedValue({ data: { succeeded: [REVIEW_A, REVIEW_B, REVIEW_C], failed: [] } });
    renderReviews(<ProductReviewsPage />);
    await screen.findByText('Sturdy chair');
    await userEvent.click(screen.getByLabelText(en('list.selectAll')));
    expect(screen.getByText(en('bulk.selected', { count: 3 }))).toBeTruthy();
    expect(screen.queryByRole('button', { name: /all matching|120/i })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: en('bulk.approve') }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    expect((postSpy.mock.calls[0]![1] as { ids: unknown[] }).ids).toHaveLength(3);
  });

  it('keeps the reason and the note when a bulk rejection is refused', async () => {
    postSpy.mockRejectedValue(apiError(503, 'MODULE_DISABLED', 'Product reviews are switched off.'));
    renderReviews(<ProductReviewsPage />);
    await selectRows('Wobbly legs');
    await userEvent.click(screen.getByRole('button', { name: en('bulk.reject') }));
    const dialog = await screen.findByRole('dialog', { name: en('reject.titleBulk', { count: 1 }) });
    await userEvent.selectOptions(within(dialog).getByLabelText(new RegExp(en('reject.reason'))), 'other');
    await userEvent.type(within(dialog).getByLabelText(new RegExp(en('reject.note'))), 'Advertises another shop');
    await userEvent.click(within(dialog).getByRole('button', { name: en('reject.submit') }));
    expect(await screen.findByText('Product reviews are switched off.')).toBeTruthy();
    const again = screen.getByRole('dialog', { name: en('reject.titleBulk', { count: 1 }) });
    expect((within(again).getByLabelText(new RegExp(en('reject.note'))) as HTMLTextAreaElement).value).toBe('Advertises another shop');
    expect((within(again).getByLabelText(new RegExp(en('reject.reason'))) as HTMLSelectElement).value).toBe('other');
  });

  it('counts only the selected rows it shows, so the number is the number decided', async () => {
    listAnswer = (): unknown => ({ data: page(ROWS, { total: 60, pageCount: 3 }) });
    renderReviews(<ProductReviewsPage />);
    await selectRows('Sturdy chair', 'Wobbly legs');
    expect(screen.getByText(en('bulk.selected', { count: 2 }))).toBeTruthy();
    listAnswer = (): unknown => ({ data: page([row({ id: REVIEW_C, title: 'Fine', version: 1 })], { page: 2, total: 60, pageCount: 3 }) });
    await userEvent.click(screen.getByRole('button', { name: /next/i }));
    await waitFor(() => expect(screen.queryByText('Sturdy chair')).toBeNull());
    expect(screen.queryByText(en('bulk.selected', { count: 2 }))).toBeNull();
    expect(screen.queryByRole('button', { name: en('bulk.approve') })).toBeNull();
  });

  it('shows the answer to the last question asked, even when an earlier one arrives later', async () => {
    renderReviews(<ProductReviewsPage />);
    await screen.findByText('Sturdy chair');
    let answerSlow: (value: unknown) => void = () => {};
    const slow = new Promise((resolve) => {
      answerSlow = resolve;
    });
    listAnswer = (): unknown => slow;
    await userEvent.click(screen.getByRole('tab', { name: en('list.tab.approved') }));
    await waitFor(() => expect(lastQuery().get('status')).toBe('approved'));
    listAnswer = (): unknown => ({ data: page([row({ id: REVIEW_C, title: 'Rejected one', status: 'rejected' })]) });
    await userEvent.click(screen.getByRole('tab', { name: en('list.tab.rejected') }));
    await screen.findByText('Rejected one');
    answerSlow({ data: page([row({ id: REVIEW_B, title: 'Approved one', status: 'approved' })]) });
    await slow;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText('Approved one')).toBeNull();
    expect(screen.getByText('Rejected one')).toBeTruthy();
  });

  it('says a refused bulk request in words', async () => {
    postSpy.mockRejectedValue(apiError(503, 'MODULE_DISABLED', 'Product reviews are switched off.'));
    renderReviews(<ProductReviewsPage />);
    await selectRows('Sturdy chair');
    await userEvent.click(screen.getByRole('button', { name: en('bulk.approve') }));
    expect(await screen.findByText('Product reviews are switched off.')).toBeTruthy();
  });
});

describe('ProductReviewsPage — where focus goes after a decision', () => {
  /** Answers the drawer, and drops a decided review from the *Pending* list. */
  function decideFromDrawer(remaining: typeof ROWS): void {
    const byDefault = getSpy.getMockImplementation()!;
    let decided = false;
    postSpy.mockImplementation(async () => {
      decided = true;
      return { data: row({ status: 'approved', version: 4 }) };
    });
    getSpy.mockImplementation((path: string) => {
      const opened = ROWS.find((review) => path === `${API}/${review.id}`);
      if (opened) return Promise.resolve({ data: detail({ ...opened, status: decided ? 'approved' : 'pending' }) });
      if (path.startsWith(`${API}?`) && decided) return Promise.resolve({ data: page(remaining) });
      return byDefault(path);
    });
  }
  const approveFromDrawer = async (title: string): Promise<void> => {
    await userEvent.click(await screen.findByText(title));
    const drawer = await screen.findByRole('dialog', { name: new RegExp(en('detail.title')) });
    await userEvent.click(await within(drawer).findByRole('button', { name: en('action.approve') }));
  };

  it('closes the panel of a review that left the tab, opens no other, and focuses the next row', async () => {
    decideFromDrawer([ROWS[0]!, ROWS[2]!]);
    renderReviews(<ProductReviewsPage />);
    await approveFromDrawer('Wobbly legs');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Fine'));
    expect(screen.getByText(en('action.approved'))).toBeTruthy();
  });

  it('focuses the list itself when no row follows', async () => {
    decideFromDrawer([]);
    renderReviews(<ProductReviewsPage />);
    await approveFromDrawer('Fine');
    await screen.findByText(en('list.empty.pending.title'));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('group', { name: en('page.title') })));
  });

  it('keeps the panel open on a tab that still lists the review', async () => {
    decideFromDrawer(ROWS);
    renderReviews(<ProductReviewsPage />);
    await screen.findByText('Sturdy chair');
    await userEvent.click(screen.getByRole('tab', { name: en('list.tab.all') }));
    await waitFor(() => expect(lastQuery().get('status')).toBe('all'));
    await approveFromDrawer('Fine');
    const drawer = screen.getByRole('dialog', { name: new RegExp(en('detail.title')) });
    expect(await within(drawer).findByText(en('action.approved'))).toBeTruthy();
    await waitFor(() => expect(drawer.contains(document.activeElement)).toBe(true));
  });

  it('focuses the select-all checkbox after a bulk decision', async () => {
    postSpy.mockResolvedValue({ data: { succeeded: [REVIEW_A], failed: [] } });
    renderReviews(<ProductReviewsPage />);
    await userEvent.click(within((await screen.findByText('Sturdy chair')).closest('tr')!).getByRole('checkbox'));
    await userEvent.click(screen.getByRole('button', { name: en('bulk.approve') }));
    await screen.findByText(en('bulk.done', { succeeded: 1, failed: 0 }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(en('list.selectAll'))));
  });
});

describe('ProductReviewsPage — a filter changed while a bulk decision runs', () => {
  it('reads the list by the filters of now, and offers no decision until its answer is on screen', async () => {
    let decide: (value: unknown) => void = () => {};
    postSpy.mockReturnValue(new Promise((resolve) => (decide = resolve)));
    renderReviews(<ProductReviewsPage />);
    await userEvent.click(within((await screen.findByText('Sturdy chair')).closest('tr')!).getByRole('checkbox'));
    await userEvent.click(screen.getByRole('button', { name: en('bulk.approve') }));
    listAnswer = (): unknown => ({ data: page([row({ id: REVIEW_C, title: 'Approved one', status: 'approved' })]) });
    await userEvent.click(screen.getByRole('tab', { name: en('list.tab.approved') }));
    await screen.findByText('Approved one');
    const before = listCalls().length;
    decide({ data: { succeeded: [REVIEW_A], failed: [] } });
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(before));
    expect(lastQuery().get('status')).toBe('approved');

    // Old rows under a new filter: nothing is decided until the new answer.
    let answer: (value: unknown) => void = () => {};
    listAnswer = (): unknown => new Promise((resolve) => (answer = resolve));
    await userEvent.click(screen.getByRole('tab', { name: en('list.tab.all') }));
    await waitFor(() => expect(lastQuery().get('status')).toBe('all'));
    await userEvent.click(within(screen.getByText('Approved one').closest('tr')!).getByRole('checkbox'));
    const approve = (): HTMLButtonElement => screen.getByRole('button', { name: en('bulk.approve') });
    expect(approve().disabled).toBe(true);
    answer({ data: page([row({ id: REVIEW_C, title: 'Approved one', status: 'approved' })]) });
    await waitFor(() => expect(approve().disabled).toBe(false));
  });

  it('asks for a typed language once, not at every letter', async () => {
    renderReviews(<ProductReviewsPage />);
    await screen.findByText('Sturdy chair');
    await userEvent.click(screen.getByRole('button', { name: 'More filters' }));
    const before = listCalls().length;
    await userEvent.type(screen.getByLabelText(en('list.filter.language')), 'pl-PL');
    await waitFor(() => expect(lastQuery().get('language')).toBe('pl-PL'));
    expect(listCalls().slice(before).filter((path) => /language=(p|pl|pl-|pl-P)(&|$)/.test(path))).toEqual([]);
  });
});

describe('ProductReviewsPage — cards on a narrow screen', () => {
  it('gives a card one checkbox, its own, and says the reports and the purchase check', async () => {
    setMobileViewport(true);
    listAnswer = (): unknown => ({ data: page([row({ id: REVIEW_A, title: 'Sturdy chair', openReportCount: 2 })]) });
    renderReviews(<ProductReviewsPage />);
    const card = (await screen.findByText('Sturdy chair')).closest<HTMLElement>('.b2b-responsive-card')!;
    expect(within(card).getAllByRole('checkbox').map((box) => box.getAttribute('aria-label'))).toEqual([
      en('list.selectRow', { product: 'Oak chair' }),
    ]);
    expect(within(card).getByText(en('detail.reportsOpen', { count: 2 }))).toBeTruthy();
    expect(within(card).getByText(en('verification.order'))).toBeTruthy();
  });

  it('names the purchase in full on a card, where no column says what is not confirmed', async () => {
    setMobileViewport(true);
    const none = { verification: 'none', verificationBasis: null, verifiedOrderId: null } as const;
    listAnswer = (): unknown => ({
      data: page([row({ id: REVIEW_A, title: 'Never', ...none }), row({ id: REVIEW_B, title: 'Lost', ...none, verificationLost: true })]),
    });
    renderReviews(<ProductReviewsPage />, { language: 'pl' });
    expect(await screen.findByText('Zakup niepotwierdzony')).toBeTruthy();
    expect(screen.getByText('Zakup już niepotwierdzony')).toBeTruthy();
  });
});

describe('ProductReviewsPage — permissions and language', () => {
  it('offers no selection and no decision without product_reviews:moderate', async () => {
    renderReviews(<ProductReviewsPage />, { permissions: READ });
    await screen.findByText('Sturdy chair');
    expect(screen.queryAllByRole('checkbox').filter((box) => box.getAttribute('aria-label')?.startsWith('Select'))).toHaveLength(0);
    expect(screen.queryByRole('button', { name: en('bulk.approve') })).toBeNull();
    expect(screen.queryByRole('button', { name: en('bulk.reject') })).toBeNull();
  });

  it('labels statuses, tabs and sorts in Polish for a Polish operator', async () => {
    listAnswer = (): unknown => ({ data: page([row({ status: 'pending' })]) });
    renderReviews(<ProductReviewsPage />, { language: 'pl', permissions: MODERATE });
    const first = (await screen.findByText('Sturdy chair')).closest('tr')!;
    expect(within(first).getByText(pl('status.pending'))).toBeTruthy();
    expect(screen.getByRole('tab', { name: pl('list.tab.rejected') })).toBeTruthy();
    expect(within(screen.getByLabelText(pl('list.filter.sort'))).getByRole('option', { name: pl('list.sort.oldest') })).toBeTruthy();
  });

  it('tells "nothing waits" apart from "no match"', async () => {
    listAnswer = (): unknown => ({ data: page([]) });
    renderReviews(<ProductReviewsPage />);
    expect(await screen.findByText(en('list.empty.pending.title'))).toBeTruthy();
    expect(screen.queryByTestId('oldest-pending')).toBeNull();
    await userEvent.type(screen.getByLabelText(en('list.search.label')), 'zz');
    expect(await screen.findByText(en('list.emptyFiltered'))).toBeTruthy();
  });

  it('says "no reviews yet" on the other tabs when nothing is there', async () => {
    listAnswer = (): unknown => ({ data: page([]) });
    renderReviews(<ProductReviewsPage />);
    await screen.findByText(en('list.empty.pending.title'));
    await userEvent.click(screen.getByRole('tab', { name: en('list.tab.approved') }));
    expect(await screen.findByText(en('list.empty.title'))).toBeTruthy();
  });
});

describe('ReportedReviewsPage — reviews with an open abuse report', () => {
  it('lists every status with an open report, the most reported first, without status tabs', async () => {
    renderReviews(<ReportedReviewsPage />, { path: '/product-reviews/reported' });
    expect(await screen.findByRole('heading', { name: en('reported.title') })).toBeTruthy();
    await screen.findByText('Sturdy chair');
    expect(lastQuery().get('reported')).toBe('true');
    expect(lastQuery().get('status')).toBe('all');
    expect(lastQuery().get('sort')).toBe('reports_desc');
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByLabelText(en('list.filter.reportedOnly'))).toBeNull();
  });

  it('says plainly when nothing is reported', async () => {
    listAnswer = (): unknown => ({ data: page([]) });
    renderReviews(<ReportedReviewsPage />, { path: '/product-reviews/reported' });
    expect(await screen.findByText(en('list.empty.reported.title'))).toBeTruthy();
  });
});
