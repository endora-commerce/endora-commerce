import type { ReactNode } from 'react';
import type { ProductVariantAxis } from '@endora-commerce/contracts';
import { format } from '../lib/i18n/format';
import { tForLocale } from '../lib/i18n/messages';
import { variantName } from './VariantOptions';

/** Issue #3558 — a part of a grouped product or a bundle that is sold in variants. */
export interface SetMemberVariant {
  id: string;
  sku: string;
  values?: Record<string, string> | undefined;
}

/** A product sold in variants that has none left. */
export function cannotBeOrdered(member: { variants?: SetMemberVariant[] | undefined }): boolean {
  return member.variants?.length === 0;
}

/** `Colour: Red · Size: M (SHIRT-R-M)`; the SKU alone when no value of the variant has a name. */
export function setMemberVariantName(
  variant: SetMemberVariant,
  axes: readonly ProductVariantAxis[] | undefined,
  locale: string,
): string {
  const name = variantName(variant, axes, locale);
  return name ? `${name} (${variant.sku})` : variant.sku;
}

/** Said in place of the button when `part`, which the set cannot do without, has nothing to choose. */
export function SetNotForSale(props: { part: string; locale: string }): ReactNode {
  return (
    <p className="m-0 text-[14px] text-fg-soft">
      {format(tForLocale(props.locale)('product.set.notForSale'), { part: props.part })}
    </p>
  );
}
