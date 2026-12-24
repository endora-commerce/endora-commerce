import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import type { ProductReviewOwn, ProductReviewOwnPage } from '@endora-commerce/contracts';
import { StorefrontApiError } from '../../lib/api/client';
import { MESSAGES } from '../../lib/i18n/messages';

/** `specs/215-product-reviews/` T079 — `/account/reviews` and its two writes (FR-018, FR-010a). */
vi.mock('next/navigation', () => ({
  usePathname: () => '/account/reviews',
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));
const revalidated: string[] = [];
vi.mock('next/cache', () => ({ revalidatePath: (path: string) => void revalidated.push(path) }));

let locale = 'en-US';
let present = true;
let session: string | undefined = 'session-cookie';
let impersonating = false;
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => session }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    ctx: { locale, salesChannelCode: 'retail' },
    modules: { isPresent: () => present },
    urlState: { languages: [], aliases: [], current: locale },
  }),
}));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({ impersonation: impersonating ? { impersonatorAdminUserId: 'admin-1' } : null }),
}));

const sent: Array<{ method: string; path: string; body?: unknown; ctx?: unknown; sessionCookie?: string }> = [];
let list: ProductReviewOwnPage | Error;
let write: unknown;
vi.mock('../../lib/api/mutations', () => ({
  apiGetAuthed: async (request: { path: string }) => {
    // The consent on the same page is `account-request-consent.test.tsx`'s.
    if (request.path.endsWith('/request-consent')) return { offered: false, active: false, text: '', textHash: '' };
    sent.push({ method: 'GET', ...request });
    if (list instanceof Error) throw list;
    return list;
  },
  apiMutate: async (request: { method: string; path: string }) => {
    sent.push(request);
    if (write instanceof Error) throw write;
    return { data: write };
  },
}));

const { default: MyReviewsPage } = await import('../../app/(account)/account/reviews/page');
const { default: ReviewsLayout } = await import('../../app/(account)/account/reviews/layout');
const { createReviewAction, deleteReviewAction, reportReviewAction, updateReviewAction } = await import('../../lib/actions/product-reviews');

const ID = '00000000-0000-4000-8000-000000000001';
const OTHER_ID = '00000000-0000-4000-8000-000000000002';
function own(overrides: Partial<ProductReviewOwn> = {}): ProductReviewOwn {
  return {
    id: ID,
    rating: 4,
    title: 'Solid',
    body: 'Line one\nhttps://example.test <b>two</b>',
    displayName: 'Anna K.',
    language: 'en-US',
    verification: 'order',
    imported: false,
    editedByShop: false,
    createdAt: '2026-12-01T10:00:00.000Z',
    reply: null,
    productId: '00000000-0000-4000-8000-0000000000aa',
    productName: 'Oak chair',
    productPath: '/p/oak-chair',
    status: 'approved',
    rejectionReason: null,
    salesChannelId: '00000000-0000-4000-8000-0000000000bb',
    version: 3,
    ...overrides,
  };
}
const pageOf = (reviews: ProductReviewOwn[], page = 1, pageCount = 1): ProductReviewOwnPage => ({ reviews, page, pageSize: 20, pageCount });
const en = MESSAGES['en-US']!;

async function render(searchParams: Record<string, string> = {}): Promise<string> {
  const html = renderToString(<>{(await MyReviewsPage({ searchParams: Promise.resolve(searchParams) })) as ReactNode}</>);
  return html.replaceAll('<!-- -->', '');
}
const posted = (fields: Record<string, string>): FormData => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
const EDIT = { reviewId: ID, expectedVersion: '3', rating: '5', title: 'Solid', body: 'Works.', displayName: 'Anna K.' };

beforeEach(() => {
  locale = 'en-US';
  present = true;
  session = 'session-cookie';
  impersonating = false;
  list = pageOf([own()]);
  write = own();
  sent.length = 0;
  revalidated.length = 0;
});

describe('/account/reviews', () => {
  it('lists the customer’s reviews with their status, the reason of a refused one and the shop’s reply', async () => {
    list = pageOf([
      own({ reply: { body: 'Thank you!', repliedAt: '2026-12-02T10:00:00.000Z' } }),
      own({ id: OTHER_ID, status: 'rejected', rejectionReason: 'off_topic', displayName: null, productName: null, productPath: null, editedByShop: true }),
    ]);
    const html = await render();
    for (const text of [
      'href="/p/oak-chair"', 'Rated 4 out of 5', en['reviews.account.status.approved'], 'Thank you!',
      en['reviews.account.status.rejected'], 'Reason: off-topic', 'Anonymous customer', en['reviews.account.productGone'], en['reviews.editedByShop'],
    ]) expect(html).toContain(text);
    // As typed: no markup and no link made of it.
    expect(html).toContain('https://example.test &lt;b&gt;two&lt;/b&gt;');
    expect(html).not.toContain('href="https://example.test');
    expect(sent[0]).toMatchObject({ path: '/api/v1/me/product-reviews?page=1', sessionCookie: 'session-cookie' });
  });

  it('reads in Polish on a Polish page', async () => {
    locale = 'pl-PL';
    list = pageOf([own({ status: 'rejected', rejectionReason: 'personal_data' })]);
    const html = await render();
    expect(html).toContain('Nieopublikowana');
    expect(html).toContain('Powód: dane osobowe');
  });

  it('leads nowhere from an empty list, and offers another try when the list cannot be read', async () => {
    list = pageOf([], 1, 0);
    const empty = await render();
    expect(empty).toContain(en['reviews.account.empty']);
    expect(empty).not.toContain('<a ');
    list = new StorefrontApiError(500, 'INTERNAL', 'boom');
    const failed = await render({ page: '2' });
    expect(failed).toContain(en['reviews.account.loadError']);
    expect(failed).toContain('href="/account/reviews?page=2"');
  });

  it('pages, reads only a whole page number, and returns to the last page past the end', async () => {
    list = pageOf([own()], 2, 3);
    const html = await render({ page: '2' });
    expect(html).toContain('Page 2 of 3');
    expect(html).toContain('href="/account/reviews"');
    expect(html).toContain('href="/account/reviews?page=3"');
    expect(html).toContain(`href="/account/reviews?page=2&amp;edit=${ID}"`);
    await render({ page: 'x' });
    expect(sent.at(-1)!.path).toBe('/api/v1/me/product-reviews?page=1');
    list = pageOf([], 4, 3);
    await expect(render({ page: '4' })).rejects.toThrow('NEXT_REDIRECT /account/reviews?page=3');
  });

  it('opens the review named by ?edit in the form, with its version', async () => {
    list = pageOf([own(), own({ id: OTHER_ID })]);
    const html = await render({ edit: ID });
    expect(html.match(/<form/g)).toHaveLength(1);
    expect(html).toContain(`name="reviewId" value="${ID}"`);
    expect(html).toContain('name="expectedVersion" value="3"');
    expect(html).toContain(en['reviews.account.editHint']);
    expect(await render({ edit: 'nothing' })).not.toContain('name="reviewId"');
  });

  it('offers no edit and no deletion in a session opened on the customer’s behalf', async () => {
    impersonating = true;
    const html = await render({ edit: ID });
    expect(html).toContain(en['reviews.account.onBehalf']);
    expect(html).toContain('Oak chair');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('edit=');
    expect(html).not.toContain(en['reviews.account.delete.title']);
  });

  it('says a deletion is done, and why one was not, by code only', async () => {
    expect(await render({ deleted: '1' })).toContain(en['reviews.account.deleted']);
    expect(await render({ error: 'DELETE_FAILED' })).toContain(en['reviews.error.DELETE_FAILED']);
    const forged = await render({ error: 'Call 555' });
    expect(forged).toContain(en['reviews.error.FAILED']);
    expect(forged).not.toContain('Call 555');
  });

  it('is not found while the module is off, also when it goes off under the request', async () => {
    present = false;
    await expect(ReviewsLayout({ children: null })).rejects.toThrow('NEXT_NOT_FOUND');
    list = new StorefrontApiError(503, 'MODULE_DISABLED', 'off');
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('asks a signed-out visitor to sign in', async () => {
    session = undefined;
    await expect(render()).rejects.toThrow('NEXT_REDIRECT /login?next=/account/reviews');
    expect(sent).toEqual([]);
  });
});

describe('the writes', () => {
  it('an edit sends the whole review and its version, and answers the new status', async () => {
    write = own({ status: 'pending' });
    const state = await updateReviewAction({ kind: 'idle' }, posted({ ...EDIT, body: 'One\r\ntwo', displayName: '' }));
    expect(state).toEqual({ kind: 'saved', status: 'pending' });
    expect(sent).toEqual([
      expect.objectContaining({
        method: 'PATCH',
        path: `/api/v1/me/product-reviews/${ID}`,
        body: { rating: 5, title: 'Solid', body: 'One\ntwo', displayName: '', expectedVersion: 3 },
      }),
    ]);
    expect(revalidated).toEqual(['/account/reviews']);
  });

  it('an invalid edit names its fields, keeps what was typed and sends nothing', async () => {
    const state = await updateReviewAction({ kind: 'idle' }, posted({ ...EDIT, rating: '9', title: 'x'.repeat(121), displayName: 'a@b.test' }));
    expect(state).toEqual({
      kind: 'refused',
      error: 'VALIDATION_FAILED',
      fields: { rating: 'reviews.form.field.rating', title: 'reviews.form.field.tooLong', displayName: 'reviews.form.field.displayName' },
      values: { rating: null, title: 'x'.repeat(121), body: 'Works.', displayName: 'a@b.test' },
    });
    expect(sent).toEqual([]);
  });

  it.each([
    ['VERSION_CONFLICT', 409, 'VERSION_CONFLICT'],
    ['PRODUCT_REVIEW_RATE_LIMITED', 429, 'PRODUCT_REVIEW_RATE_LIMITED'],
    ['SOMETHING_NEW', 500, 'SAVE_FAILED'],
  ])('a refusal %s keeps the text and answers a code this storefront has words for', async (code, status, answered) => {
    write = new StorefrontApiError(status, code, 'An English sentence.');
    const state = await updateReviewAction({ kind: 'idle' }, posted(EDIT));
    expect(state).toMatchObject({ kind: 'refused', error: answered, values: { body: 'Works.' } });
  });

  it('an expired session keeps the text instead of leaving the page', async () => {
    session = undefined;
    expect(await updateReviewAction({ kind: 'idle' }, posted(EDIT))).toMatchObject({ kind: 'refused', error: 'UNAUTHORIZED', values: { body: 'Works.' } });
  });

  it('a deletion returns to the list with its outcome', async () => {
    write = null;
    await expect(deleteReviewAction(posted({ reviewId: ID }))).rejects.toThrow('NEXT_REDIRECT /account/reviews?deleted=1');
    expect(sent).toEqual([expect.objectContaining({ method: 'DELETE', path: `/api/v1/me/product-reviews/${ID}` })]);
    write = new StorefrontApiError(404, 'PRODUCT_REVIEW_NOT_FOUND', 'gone');
    await expect(deleteReviewAction(posted({ reviewId: ID }))).rejects.toThrow('NEXT_REDIRECT /account/reviews?error=PRODUCT_REVIEW_NOT_FOUND');
  });

  const PRODUCT = '00000000-0000-4000-8000-0000000000aa';
  const NEW = { productId: PRODUCT, rating: '5', title: '', body: 'Works.', displayName: '' };

  it('a new review sends the product and the form, an emptied name included, and refreshes nothing', async () => {
    write = own({ status: 'approved' });
    expect(await createReviewAction({ kind: 'idle' }, posted(NEW))).toEqual({ kind: 'saved', status: 'approved' });
    expect(sent).toEqual([
      expect.objectContaining({
        method: 'POST',
        path: '/api/v1/product-reviews',
        body: { productId: PRODUCT, rating: 5, title: '', body: 'Works.', displayName: '' },
      }),
    ]);
    // A refresh would answer "already reviewed" and take the form, and its message, away.
    expect(revalidated).toEqual([]);
  });

  it.each([
    ['PRODUCT_REVIEW_ALREADY_EXISTS', 409],
    ['PRODUCT_REVIEW_PURCHASE_REQUIRED', 422],
    ['PRODUCT_REVIEWS_NOT_OFFERED', 404],
    ['PRODUCT_NOT_FOUND', 404],
    ['PRODUCT_REVIEW_ON_BEHALF_REFUSED', 403],
  ])('a new review refused with %s says so and keeps the text', async (code, status) => {
    write = new StorefrontApiError(status, code, 'An English sentence.');
    expect(await createReviewAction({ kind: 'idle' }, posted(NEW))).toMatchObject({ kind: 'refused', error: code, values: { body: 'Works.' } });
    expect(en).toHaveProperty([`reviews.error.${code}`]);
  });

  it('a report sends the reason alone', async () => {
    write = null;
    expect(await reportReviewAction({ kind: 'idle' }, posted({ reviewId: ID, reason: 'spam' }))).toEqual({ kind: 'sent' });
    expect(sent).toEqual([expect.objectContaining({ method: 'POST', path: `/api/v1/product-reviews/${ID}/reports`, body: { reason: 'spam' } })]);
  });

  it('a report without a reason, a refused one and one without a session say why', async () => {
    expect(await reportReviewAction({ kind: 'idle' }, posted({ reviewId: ID, reason: '' }))).toEqual({ kind: 'refused', error: 'REASON_REQUIRED' });
    expect(sent).toEqual([]);
    write = new StorefrontApiError(422, 'PRODUCT_REVIEW_OWN_REVIEW', 'x');
    expect(await reportReviewAction({ kind: 'idle' }, posted({ reviewId: ID, reason: 'spam' }))).toEqual({ kind: 'refused', error: 'PRODUCT_REVIEW_OWN_REVIEW' });
    session = undefined;
    expect(await reportReviewAction({ kind: 'idle' }, posted({ reviewId: ID, reason: 'spam' }))).toEqual({ kind: 'refused', error: 'UNAUTHORIZED' });
  });
});
