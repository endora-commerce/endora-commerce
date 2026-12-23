'use client';

import { useState, type ReactNode } from 'react';
import { format } from '../../lib/i18n/format';
import { useTranslator } from '../../lib/i18n/translation-overrides';
import { accessConfirmDialog } from '../account/AccessConfirmDialog';

/** *Delete* on one of the customer's reviews: asks first, because nothing brings the review back. */
export function DeleteReviewButton({
  reviewId,
  productName,
  locale,
  deleteAction,
}: {
  reviewId: string;
  productName: string;
  locale: string;
  deleteAction: (formData: FormData) => void | Promise<void>;
}): ReactNode {
  const t = useTranslator(locale);
  const [failed, setFailed] = useState(false);
  return accessConfirmDialog({
    t,
    locale,
    triggerClassName: 'btn btn--outline btn--sm min-h-touch border-bad text-bad',
    field: { name: 'reviewId', value: reviewId },
    action: deleteAction,
    copy: {
      trigger: t('reviews.account.delete'),
      title: t('reviews.account.delete.title'),
      body: format(t('reviews.account.delete.body'), { product: productName }),
      confirm: t('reviews.account.delete.confirm'),
      pending: t('reviews.account.delete.pending'),
      failed: t('reviews.error.DELETE_FAILED'),
    },
    failed,
    setFailed,
  });
}
