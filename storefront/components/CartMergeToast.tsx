import type { ReactNode } from 'react';
import { tForLocale } from '../lib/i18n/messages';
import { readCartMergeFlash } from '../lib/session';
import { getServerContext } from '../lib/server-context';
import { ForgetFlash } from './ForgetFlash';

/**
 * Feature 037-cart-merge-on-login — post-login confirmation toast.
 *
 * Server component that reads the `b2b_cart_merge_flash` cookie on
 * render and renders the localized confirmation copy if it was set.
 * `ForgetFlash` drops the cookie once the browser shows the toast: a
 * render may not change a cookie, and doing so failed every page until
 * the cookie expired.
 * Returns `null` when there is no flash to show — including when the
 * merge had no observable effect (FR-018).
 *
 * The toast lives in the root layout so it shows on whichever page the
 * login redirect lands on (the default `/account`, or a custom `?next=`
 * target like `/cart`). If the cookie could not be dropped, the toast
 * shows again until the cookie expires, thirty seconds after sign-in.
 */
export async function CartMergeToast(): Promise<ReactNode> {
  const outcome = await readCartMergeFlash();
  if (outcome === null) return null;

  const { locale } = await getServerContext();
  const message = tForLocale(locale)(
    outcome === 'adopted' ? 'cart.merge.adopted' : 'cart.merge.merged',
  );

  return (
    <div
      role="status"
      aria-live="polite"
      className="border-b border-line bg-ok-soft px-[16px] py-[10px] text-[13px] text-ok"
      data-testid="cart-merge-toast"
      data-outcome={outcome}
    >
      <span>{message}</span>
      <ForgetFlash name="cart-merge" />
    </div>
  );
}
