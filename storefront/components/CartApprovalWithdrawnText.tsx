'use client';

import type { ReactNode } from 'react';
import { useTranslator } from '../lib/i18n/translation-overrides';

/** What a page other than the cart's says when a change made there withdrew the cart's approval (issue #3633). */
export function CartApprovalWithdrawnText({ locale }: { locale: string }): ReactNode {
  return useTranslator(locale)('commerce.cart.approval.changed');
}
