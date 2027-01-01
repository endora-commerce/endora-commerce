import type { ReactNode } from 'react';
import { CheckCircle2, Clock, XCircle, type LucideIcon } from 'lucide-react';
import type { ProductReviewStatus } from '@endora-commerce/contracts';
import { Badge, type BadgeProps } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { reviewStatusLabels } from '../lib/labels.js';

const LOOK: Readonly<Record<ProductReviewStatus, { readonly variant: BadgeProps['variant']; readonly icon: LucideIcon }>> = {
  pending: { variant: 'warning', icon: Clock },
  approved: { variant: 'success', icon: CheckCircle2 },
  // A decision like the other two, not an error: no red.
  rejected: { variant: 'secondary', icon: XCircle },
};

/** A review's status in words, with a colour and an icon that repeat them. */
export function ReviewStatusBadge({ status }: { readonly status: ProductReviewStatus }): ReactNode {
  const t = useTranslation('product_reviews');
  const { variant, icon: Icon } = LOOK[status];
  return (
    <Badge variant={variant} className="gap-1 whitespace-nowrap">
      <Icon aria-hidden="true" className="size-3" />
      {reviewStatusLabels.label(t, status)}
    </Badge>
  );
}
