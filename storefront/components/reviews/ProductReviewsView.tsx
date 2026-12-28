import type { ReactNode } from 'react';
import { createReviewAction, reportReviewAction } from '../../lib/actions/product-reviews';
import { pathAt } from '../../lib/arrived-at';
import { LocalizedLink } from '../../lib/i18n/localized-link';
import { tForLocale, type Translator } from '../../lib/i18n/messages';
import type { ProductReviewsData } from '../../lib/reviews/product-reviews-read';
import { verificationStatement } from '../../lib/reviews/verification-statement';
import { RatingSummary } from './RatingSummary';
import { ReportReviewButton } from './ReportReviewButton';
import { ReviewForm } from './ReviewForm';
import { ReviewItem } from './ReviewItem';
import { ReviewsPagination } from './ReviewsPagination';
import { ScrollToReviews } from './ScrollToReviews';

/**
 * The reviews of a product (`specs/215-product-reviews/contracts/storefront-rendering.md` §2): the
 * summary, how the shop checks reviews, one page of them, and what the viewer may do. The statement
 * stands above the list, and also where there is no review yet (FR-036).
 */
export function ProductReviewsView({
  data,
  productPath,
  variant,
  locale,
  timeZone,
}: {
  data: ProductReviewsData;
  /** The page's own address, which its links and the way back from sign-in keep. */
  productPath: string;
  /** The chosen variant's SKU, kept while paging. */
  variant: string | null;
  locale: string;
  timeZone: string;
}): ReactNode {
  const t = tForLocale(locale);
  const { page, eligibility } = data;
  const hrefOf = (target: number): string => {
    const query = new URLSearchParams();
    if (variant) query.set('variant', variant);
    if (target > 1) query.set('reviewsPage', String(target));
    const text = query.toString();
    return `${productPath}${text ? `?${text}` : ''}#reviews`;
  };

  return (
    <section id="reviews" aria-labelledby="reviews-heading" className="mt-[40px] scroll-mt-[90px] border-t border-line pt-[24px]">
      <ScrollToReviews />
      <h2 id="reviews-heading" className="m-0 mb-4 text-[20px] font-semibold text-fg">
        {t('reviews.section.heading')}
      </h2>
      <div className="grid grid-cols-[minmax(0,340px)_minmax(0,1fr)] gap-[32px] max-[920px]:grid-cols-1">
        <div className="grid content-start gap-6">
          <RatingSummary summary={page.summary} locale={locale} t={t} />
          <WriteArea data={data} productPath={productPath} locale={locale} t={t} />
        </div>
        <div className="min-w-0">
          <h3 className="m-0 mb-1 text-[14px] font-semibold text-fg">{t('reviews.section.statement')}</h3>
          <p className="m-0 mb-6 max-w-[80ch] whitespace-pre-line text-[13px] text-muted">
            {page.verificationStatement ?? verificationStatement(t, { policy: page.statementPolicy, mode: page.moderationMode })}
          </p>
          {page.reviews.length === 0 ? (
            <p className="m-0">{t('reviews.section.empty')}</p>
          ) : (
            <ul className="m-0 grid list-none gap-5 p-0">
              {page.reviews.map((review) => (
                <li key={review.id} className="min-w-0 border-t border-line pt-5">
                  <ReviewItem review={review} locale={locale} timeZone={timeZone} t={t}>
                    {eligibility?.canReport && eligibility.existingReviewId !== review.id ? (
                      <ReportReviewButton
                        reviewId={review.id}
                        author={review.displayName ?? t('reviews.anonymous')}
                        locale={locale}
                        action={reportReviewAction}
                      />
                    ) : null}
                  </ReviewItem>
                </li>
              ))}
            </ul>
          )}
          <ReviewsPagination page={page.page} pageCount={page.pageCount} hrefOf={hrefOf} t={t} />
        </div>
      </div>
    </section>
  );
}

/** The form, the way to it, or why there is none. */
function WriteArea({
  data: { page, signedIn, eligibility },
  productPath,
  locale,
  t,
}: {
  data: ProductReviewsData;
  productPath: string;
  locale: string;
  t: Translator;
}): ReactNode {
  if (!signedIn) {
    return (
      <p className="m-0">
        <LocalizedLink href={`/login?next=${encodeURIComponent(pathAt(productPath, 'reviews'))}`} className="btn btn--outline min-h-touch">
          {t('reviews.section.signIn')}
        </LocalizedLink>
      </p>
    );
  }
  // The customer's rights could not be read, so nothing is offered that might be refused.
  if (eligibility === null) return null;
  if (eligibility.canReview) {
    return (
      <div className="grid gap-3">
        <h3 className="m-0 text-[16px] font-semibold text-fg">{t('reviews.section.write')}</h3>
        <ReviewForm
          action={createReviewAction}
          locale={locale}
          hidden={{ productId: page.productId }}
          initial={{ rating: null, title: '', body: '', displayName: eligibility.defaultDisplayName ?? '' }}
          submitLabel={t('reviews.section.submit')}
          pendingLabel={t('reviews.section.submitting')}
        >
          <OwnReviewsLink t={t} />
        </ReviewForm>
      </div>
    );
  }
  switch (eligibility.reason) {
    case 'already_reviewed':
      return (
        <div className="grid justify-items-start gap-2">
          <p className="m-0">{t('reviews.section.alreadyReviewed')}</p>
          <OwnReviewsLink t={t} />
        </div>
      );
    case 'purchase_required':
      return <p className="m-0 text-muted">{t('reviews.section.purchaseRequired')}</p>;
    case 'on_behalf':
      return <p className="m-0 text-muted">{t('reviews.error.PRODUCT_REVIEW_ON_BEHALF_REFUSED')}</p>;
    default:
      return null;
  }
}

function OwnReviewsLink({ t }: { t: Translator }): ReactNode {
  return (
    <LocalizedLink href="/account/reviews" className="inline-flex min-h-touch items-center underline underline-offset-2">
      {t('reviews.section.toOwn')}
    </LocalizedLink>
  );
}
