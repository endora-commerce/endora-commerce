import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { ProductReviewOwn, ProductReviewRequestConsentState } from '@endora-commerce/contracts';
import { CartSubmitButton } from '../../../../components/CartSubmitButton';
import { FocusOnMount } from '../../../../components/account/FocusOnMount';
import { DeleteReviewButton } from '../../../../components/reviews/DeleteReviewButton';
import { RatingStars } from '../../../../components/reviews/RatingStars';
import { ReviewForm } from '../../../../components/reviews/ReviewForm';
import { ConsentBox } from '../../../../components/reviews/ReviewRequestConsentField';
import { ReviewsPagination } from '../../../../components/reviews/ReviewsPagination';
import { deleteReviewAction, saveRequestConsentAction, updateReviewAction } from '../../../../lib/actions/product-reviews';
import { getMe } from '../../../../lib/api/account';
import { StorefrontApiError } from '../../../../lib/api/client';
import { getRequestConsent, listOwnReviews } from '../../../../lib/api/product-reviews';
import { format } from '../../../../lib/i18n/format';
import { LocalizedLink } from '../../../../lib/i18n/localized-link';
import { tForLocale, type Translator } from '../../../../lib/i18n/messages';
import { localeRedirect } from '../../../../lib/i18n/navigation';
import { REVIEW_ERRORS } from '../../../../lib/reviews/review-form-state';
import { getServerContext } from '../../../../lib/server-context';
import { getSessionCookie } from '../../../../lib/session';
import { readCount } from '../../../../lib/url-typed-values';

/** Not indexed: one customer's own record. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

const PATH = '/account/reviews';
const HEADING_ID = 'reviews-heading';
const EDIT_HEADING_ID = 'reviews-edit-heading';
const REQUESTS_HEADING_ID = 'review-requests-heading';
/** What the page says after the box was saved. The first message under the heading, as after a deletion. */
const REQUESTS_SAVED = { 'requests-on': 'reviews.requests.on', 'requests-off': 'reviews.requests.off' } as const;

/**
 * The customer's own reviews on every sales channel (`specs/215-product-reviews/` FR-018,
 * `contracts/storefront-rendering.md` §5): each with its status, why it was not published, and the
 * shop's reply. `?edit=<id>` opens one in the review form, in its place in the list; *Delete* asks
 * first. In a session opened on the customer's behalf neither is offered (FR-010a). Under the list the
 * customer agrees to e-mails asking for a review, or withdraws (FR-063); on their behalf it can only be
 * withdrawn.
 */
export default async function MyReviewsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; edit?: string; deleted?: string; status?: string; error?: string }>;
}): Promise<ReactNode> {
  const { locale, ctx } = await getServerContext();
  const session = await getSessionCookie();
  if (!session) return await localeRedirect(`/login?next=${PATH}`);
  const sp = await searchParams;
  const page = readCount(sp.page) ?? 1;
  const t = tForLocale(locale);

  const [me, list, consent] = await Promise.all([
    getMe(session),
    listOwnReviews(session, ctx, page).catch((err: unknown) => {
      if (err instanceof StorefrontApiError && err.code === 'MODULE_DISABLED') notFound();
      return null;
    }),
    // Optional here: without it the page is the list of reviews.
    getRequestConsent(session, ctx).catch(() => null),
  ]);
  // The last review of the last page was deleted, or the address names a page that never was.
  if (list && list.reviews.length === 0 && list.pageCount > 0 && page > list.pageCount) {
    return await localeRedirect(`${PATH}?page=${list.pageCount}`);
  }
  const onBehalf = me.impersonation !== null;
  const deleted = sp.deleted === '1';
  const savedKey = sp.status === 'requests-on' || sp.status === 'requests-off' ? REQUESTS_SAVED[sp.status] : null;
  const consentShown = consent !== null && (consent.active || (consent.offered && !onBehalf)) ? consent : null;
  const errorKey = REVIEW_ERRORS.errorKey(sp.error);
  const hrefOf = (target: number): string => (target === 1 ? PATH : `${PATH}?page=${target}`);

  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={HEADING_ID} tabIndex={-1} className="focus:outline-none">
          {t('reviews.account.heading')}
        </h2>
        <div role="status" className="text-[13px] text-muted">
          {deleted ? t('reviews.account.deleted') : savedKey ? t(savedKey) : ''}
        </div>
        {/* Keyed by the list, so a second deletion in a row moves focus again. */}
        {deleted ? <FocusOnMount key={list?.reviews.map((review) => review.id).join()} targetId={HEADING_ID} /> : null}
        {savedKey ? <FocusOnMount key={savedKey} targetId={HEADING_ID} /> : null}
      </div>
      {errorKey ? (
        <p role="alert" className="b2b-auth__error">
          {t(errorKey)}
        </p>
      ) : null}
      {onBehalf ? <p className="text-[13px] text-muted">{t('reviews.account.onBehalf')}</p> : null}
      {list === null ? (
        <div role="alert" className="mt-4 grid justify-items-start gap-2">
          <p className="m-0">{t('reviews.account.loadError')}</p>
          <LocalizedLink href={hrefOf(page)} className="btn btn--outline btn--sm min-h-touch">
            {t('reviews.account.retry')}
          </LocalizedLink>
        </div>
      ) : list.reviews.length === 0 ? (
        <p>{t('reviews.account.empty')}</p>
      ) : (
        <>
          <ul className="mt-4 grid list-none gap-4 p-0">
            {list.reviews.map((review) => (
              <li key={review.id} className="min-w-0 rounded-md border border-line p-4">
                <OwnReview
                  review={review}
                  editing={!onBehalf && sp.edit === review.id}
                  actions={!onBehalf}
                  listHref={hrefOf(page)}
                  editHref={`${PATH}?${new URLSearchParams({ ...(page > 1 ? { page: String(page) } : {}), edit: review.id }).toString()}`}
                  locale={locale}
                  t={t}
                />
              </li>
            ))}
          </ul>
          <ReviewsPagination page={list.page} pageCount={list.pageCount} hrefOf={hrefOf} t={t} />
        </>
      )}
      {consentShown ? <ReviewRequests consent={consentShown} t={t} /> : null}
    </>
  );
}

function ReviewRequests({ consent, t }: { consent: ProductReviewRequestConsentState; t: Translator }): ReactNode {
  return (
    <section aria-labelledby={REQUESTS_HEADING_ID} className="mt-8 border-t border-line pt-4">
      <h3 id={REQUESTS_HEADING_ID} className="m-0 text-[15px]">
        {t('reviews.requests.heading')}
      </h3>
      {/* Keyed by the stored state: the box shows what is saved after every answer. */}
      <form key={`${consent.active}-${consent.textHash}`} action={saveRequestConsentAction} className="mt-2 grid justify-items-start gap-2">
        <input type="hidden" name="textHash" value={consent.textHash} />
        <ConsentBox name="reviewRequestConsent" text={consent.text} ticked={consent.active} />
        <CartSubmitButton
          className="btn btn--outline btn--sm min-h-touch"
          label={t('reviews.requests.save')}
          pendingLabel={t('reviews.requests.saving')}
        />
      </form>
    </section>
  );
}

function OwnReview({
  review,
  editing,
  actions,
  listHref,
  editHref,
  locale,
  t,
}: {
  review: ProductReviewOwn;
  editing: boolean;
  actions: boolean;
  listHref: string;
  editHref: string;
  locale: string;
  t: Translator;
}): ReactNode {
  const product = review.productName ?? t('reviews.account.productGone');
  return (
    <article className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 min-w-0 text-[15px] [overflow-wrap:anywhere]">
          {review.productPath ? (
            <LocalizedLink href={review.productPath} className="underline underline-offset-2">
              {product}
            </LocalizedLink>
          ) : (
            product
          )}
        </h3>
        <span className="b2b-badge">{t(`reviews.account.status.${review.status}`)}</span>
      </div>
      {review.status === 'rejected' && review.rejectionReason ? (
        <p className="m-0 text-[13px] text-fg-soft">
          {format(t('reviews.account.reason'), { reason: t(`reviews.reason.${review.rejectionReason}`) })}
        </p>
      ) : null}
      {editing ? (
        <section aria-labelledby={EDIT_HEADING_ID} className="grid gap-2">
          <h4 id={EDIT_HEADING_ID} tabIndex={-1} className="m-0 text-[14px] focus:outline-none">
            {t('reviews.account.editHeading')}
          </h4>
          <FocusOnMount targetId={EDIT_HEADING_ID} />
          <ReviewForm
            key={review.id}
            action={updateReviewAction}
            locale={locale}
            hidden={{ reviewId: review.id, expectedVersion: String(review.version) }}
            initial={{
              rating: review.rating,
              title: review.title ?? '',
              body: review.body ?? '',
              displayName: review.displayName ?? '',
            }}
            submitLabel={t('reviews.form.save')}
            pendingLabel={t('reviews.form.saving')}
            hint={t('reviews.account.editHint')}
            cancel={
              <LocalizedLink href={listHref} className="btn btn--outline min-h-touch">
                {t('reviews.account.cancel')}
              </LocalizedLink>
            }
          >
            <LocalizedLink href={listHref} className="btn btn--outline min-h-touch">
              {t('reviews.account.done')}
            </LocalizedLink>
          </ReviewForm>
        </section>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
            <RatingStars rating={review.rating} locale={locale} t={t} />
            <span>{review.displayName ?? t('reviews.anonymous')}</span>
            <time dateTime={review.createdAt}>{new Date(review.createdAt).toLocaleDateString(locale)}</time>
            {review.editedByShop ? <span>{t('reviews.editedByShop')}</span> : null}
          </div>
          {review.title ? (
            <p lang={review.language} className="m-0 font-semibold [overflow-wrap:anywhere]">
              {review.title}
            </p>
          ) : null}
          {review.body ? (
            <p lang={review.language} className="m-0 whitespace-pre-line [overflow-wrap:anywhere]">
              {review.body}
            </p>
          ) : null}
          {review.reply ? (
            <div className="rounded-sm bg-surface-alt p-3">
              <p className="m-0 text-[13px] font-semibold">{t('reviews.shopReply')}</p>
              <p className="m-0 whitespace-pre-line [overflow-wrap:anywhere]">{review.reply.body}</p>
            </div>
          ) : null}
          {actions ? (
            <div className="flex flex-wrap items-center gap-2">
              <LocalizedLink
                href={editHref}
                aria-label={format(t('reviews.account.editNamed'), { product })}
                className="btn btn--outline btn--sm min-h-touch"
              >
                {t('reviews.account.edit')}
              </LocalizedLink>
              <DeleteReviewButton reviewId={review.id} productName={product} locale={locale} deleteAction={deleteReviewAction} />
            </div>
          ) : null}
        </>
      )}
    </article>
  );
}
