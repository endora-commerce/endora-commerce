import type { ReactNode } from 'react';
import { LocalizedLink } from '../../lib/i18n/localized-link';
import { format } from '../../lib/i18n/format';
import type { tForLocale } from '../../lib/i18n/messages';

/** Minimal product info shown for a shopping-list row. */
export interface ShoppingListResolvedProduct {
  name: string;
  sku: string;
  slug: string;
  /** `name`: what the variant is chosen by, `Colour: Blue · Size: M`; `null` when it has no named value. */
  variants: ReadonlyArray<{ id: string; sku: string; name: string | null }>;
}

/** A saved variant as the list and its reports name it. */
export function shoppingListVariantText(
  variant: ShoppingListResolvedProduct['variants'][number],
  t: ReturnType<typeof tForLocale>,
): string {
  return variant.name ?? format(t('account.shoppingList.variant'), { sku: variant.sku });
}

/**
 * A shopping-list line's product: its name and SKU linking to its page. A product that no longer
 * resolves in the sales channel is said to be no longer available, in the words of the report
 * after adding the list to the cart (issue #3384) — never by its record id. A variant is named by what it is
 * chosen by, or by its SKU without that, and one the product no longer has is said to be no longer
 * available (issue #3414).
 */
export function ShoppingListProductCell({
  product,
  variantId,
  t,
}: {
  product: ShoppingListResolvedProduct | null;
  variantId: string | null;
  t: ReturnType<typeof tForLocale>;
}): ReactNode {
  if (!product) return <span className="text-fg-soft">{t('shoppingList.skip.product_not_found')}</span>;
  const variant = product.variants.find((candidate) => candidate.id === variantId);
  return (
    <>
      <LocalizedLink href={`/p/${product.slug}`} className="b2b-account__link b2b-account__link--stacked">
        <span className="font-medium">{product.name}</span>
        <span className="text-xs text-fg-soft">{format(t('account.common.sku'), { sku: product.sku })}</span>
      </LocalizedLink>
      {variantId ? (
        <span className="text-xs text-fg-soft">
          {' · '}
          {variant ? shoppingListVariantText(variant, t) : t('shoppingList.skip.variant_unavailable')}
        </span>
      ) : null}
    </>
  );
}
