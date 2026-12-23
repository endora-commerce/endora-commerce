import type { ReactNode } from 'react';
import { Star } from 'lucide-react';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { cn } from '@endora-commerce/admin-kit/lib';

/**
 * A read-only rating, one to five stars (`specs/215-product-reviews/contracts/admin-surfaces.md` §2).
 * The admin kit has no rating display, and the storefront's is its own; this one is the stars and the
 * number in words for a screen reader, never an input — an operator cannot change a rating (FR-027).
 */
export function RatingStars({ rating, className }: { readonly rating: number; readonly className?: string }): ReactNode {
  const t = useTranslation('product_reviews');
  const whole = Math.max(0, Math.min(5, Math.round(rating)));
  return (
    <span role="img" aria-label={t('rating.label', { rating: whole })} className={cn('inline-flex items-center gap-0.5', className)}>
      {[1, 2, 3, 4, 5].map((position) => (
        <Star
          key={position}
          aria-hidden="true"
          className={cn('size-3.5', position <= whole ? 'fill-current text-[var(--warn)]' : 'text-muted-foreground/50')}
        />
      ))}
    </span>
  );
}
