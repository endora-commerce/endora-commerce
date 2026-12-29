import type { ReactNode } from 'react';
import { format } from '../lib/i18n/format';
import { tForLocale } from '../lib/i18n/messages';
import { describeAttributeValues } from './VariantPicker';

/** Issue #3558 — a part of a grouped product or a bundle that is sold in variants. */
export interface SetMemberVariant {
  id: string;
  sku: string;
  variantAttributeValues: Record<string, unknown>;
}

/** A product sold in variants that has none left. */
export function cannotBeOrdered(member: { variants?: SetMemberVariant[] | undefined }): boolean {
  return member.variants?.length === 0;
}

/** `Color: red · Size: M (SHIRT-R-M)`; the SKU alone when the variant has no values. */
export function setMemberVariantName(variant: SetMemberVariant): string {
  return Object.keys(variant.variantAttributeValues).length === 0
    ? variant.sku
    : `${describeAttributeValues(variant.variantAttributeValues)} (${variant.sku})`;
}

/** Said in place of the button when `part`, which the set cannot do without, has nothing to choose. */
export function SetNotForSale(props: { part: string; locale: string }): ReactNode {
  return (
    <p className="m-0 text-[14px] text-fg-soft">
      {format(tForLocale(props.locale)('product.set.notForSale'), { part: props.part })}
    </p>
  );
}
