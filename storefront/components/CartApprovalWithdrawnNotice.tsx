import type { ReactNode } from 'react';
import { approvalWithdrawn, CART_UNAVAILABLE, getCart } from '../lib/api/cart';
import type { RequestContext } from '../lib/api/client';
import { tForLocale } from '../lib/i18n/messages';
import { LocalizedLink } from '../lib/i18n/localized-link';

/**
 * Issue #3633 — on a page that has just added lines to the cart (quick order, a shopping list):
 * whether that withdrew the cart's approval, read from the cart of the store in `ctx`. A cart that cannot be read
 * says nothing here; the cart page says it. Awaited by the page, before it renders.
 */
export async function cartApprovalWithdrawnNotice(
  session: string,
  locale: string,
  ctx: RequestContext,
): Promise<ReactNode> {
  const result = await getCart({ session }, ctx).catch(() => null);
  if (!result || result === CART_UNAVAILABLE || !approvalWithdrawn(result.cart)) return null;
  const t = tForLocale(locale);
  return (
    <p className="b2b-auth__warning my-[12px] rounded-md px-[16px] py-[12px] text-[14px]" role="status">
      {t('commerce.cart.approval.changed')}{' '}
      <LocalizedLink href="/cart" className="b2b-account__link">
        {t('product.cartPopup.goToCart')}
      </LocalizedLink>
    </p>
  );
}
