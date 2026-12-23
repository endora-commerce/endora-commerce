import type { ReactNode } from 'react';
import { requireModulePresent } from '../../../../lib/module-gate';

/** The customer's reviews belong to `product_reviews`; while it is off they answer not-found. */
export default async function ReviewsLayout({ children }: { children: ReactNode }): Promise<ReactNode> {
  await requireModulePresent('product_reviews');
  return children;
}
