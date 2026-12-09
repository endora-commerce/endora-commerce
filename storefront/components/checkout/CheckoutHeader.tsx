import type { ReactNode } from 'react';
import { LocalizedLink } from '../../lib/i18n/localized-link';
import { tForLocale } from '../../lib/i18n/messages';
import { format } from '../../lib/i18n/format';
import { getShopInfo } from '../../lib/api/shop';
import { getServerContext } from '../../lib/server-context';
import {
  REFERENCE_BRAND_MARK,
  resolveStorefrontBrandName,
} from '../../lib/theme/reference-brand';

/**
 * Minimal checkout chrome (feature 036, US5). On `/checkout*` routes the root
 * layout swaps the full storefront header (nav, search, mega-menu, cart) for
 * this single-element header — only the brand logo — to remove distractions
 * from the buyer's path to "Place order".
 *
 * A server component that reads the request's language and the configured shop
 * name itself (as `CartMergeToast` does for locale), so the layout renders it
 * as `<CheckoutHeader />` with nothing to thread. The visible brand is
 * `shop.name` when set, otherwise the reference name (issue #2386).
 */
export async function CheckoutHeader(): Promise<ReactNode> {
  const { locale, ctx } = await getServerContext();
  const shop = await getShopInfo(ctx);
  return <CheckoutHeaderView locale={locale} brandName={resolveStorefrontBrandName(shop.name)} />;
}

/** The header itself, in `locale`, with the resolved shop brand name. */
export function CheckoutHeaderView(props: { locale: string; brandName: string }): ReactNode {
  const t = tForLocale(props.locale);
  return (
    <header className="industria-header b2b-checkout-header" role="banner">
      <div className="mx-auto flex h-[64px] max-w-[1360px] items-center justify-center px-[24px]">
        {/* Same brand mark as the full storefront header so the logo looks
            identical across checkout and the rest of the site. */}
        <LocalizedLink
          href="/"
          className="industria-header__brand"
          aria-label={format(t('commerce.checkoutHeader.homeLabel'), { brand: props.brandName })}
        >
          <span className="industria-header__mark">{REFERENCE_BRAND_MARK}</span>
          <span className="industria-header__brand__name">
            {props.brandName}
            <small>{t('commerce.checkoutHeader.tagline')}</small>
          </span>
        </LocalizedLink>
      </div>
    </header>
  );
}
