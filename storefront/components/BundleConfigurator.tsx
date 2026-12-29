import type { ReactNode } from 'react';
import type { ProductVariantAxis } from '@endora-commerce/contracts';
import { SetNotForSale, cannotBeOrdered, setMemberVariantName, type SetMemberVariant } from './set-member-variants';

/**
 * Feature 002 US5 — bundle configurator on the PDP. SSR-renders a per-slot
 * <fieldset> with a labelled <select> of options + a quantity input
 * carrying min/max attributes from the slot. The "Add to cart" CTA is
 * `aria-disabled` when any slot is required (minQuantity > 0) so SSR
 * users see it's blocked until they pick a configuration; client-side
 * enhancement will toggle it after live `/bundle-configuration/validate`.
 *
 * An option sold in variants is offered as each of them (issue #3558). A required slot with nothing
 * to choose leaves the bundle not for sale; an optional one is left out.
 */

export interface BundleConfiguratorSlot {
  id: string;
  name: Record<string, string>;
  minQuantity: number;
  maxQuantity: number;
  position: number;
  options: Array<{
    id: string;
    defaultQuantity: number;
    position: number;
    product: {
      id: string;
      sku: string;
      slug: string;
      name: string;
      primaryAssetUrl: string | null;
      price: { amount: number; currency: string } | null;
      /** On a product sold in variants: the ones to choose from. */
      variants?: SetMemberVariant[] | undefined;
      variantAxes?: ProductVariantAxis[] | undefined;
    };
  }>;
}

export interface BundleConfiguratorLabels {
  addToCart: string;
  requiredSlot: string;
}

function localize(blob: Record<string, string>, locale: string): string {
  return blob[locale] ?? blob['en-US'] ?? Object.values(blob)[0] ?? '';
}

export function BundleConfigurator(props: {
  productSlug: string;
  slots: BundleConfiguratorSlot[];
  labels: BundleConfiguratorLabels;
  locale: string;
  /**
   * Server action that resolves the selected slot options and adds them to
   * the cart. The bundle is "exploded" into one cart line per selected slot
   * (mirrors grouped products) because the cart API has no native bundle
   * line. Each slot submits `slot_<slotId>_product` (the option's product id,
   * or `productId:variantId`)
   * and `slot_<slotId>_qty`.
   */
  addToCartAction: (formData: FormData) => void | Promise<void>;
}): ReactNode {
  if (props.slots.length === 0) return null;

  const slots = props.slots.map((slot) => ({ ...slot, options: slot.options.filter((option) => !cannotBeOrdered(option.product)) }));
  const empty = slots.find((slot) => slot.minQuantity > 0 && slot.options.length === 0);
  if (empty) return <SetNotForSale part={localize(empty.name, props.locale)} locale={props.locale} />;
  const offered = slots.filter((slot) => slot.options.length > 0);
  if (offered.length === 0) return null;

  const hasRequiredSlot = offered.some((s) => s.minQuantity > 0);

  return (
    <form className="flex flex-col gap-4" action={props.addToCartAction}>
      {offered.map((slot) => {
        const slotName = localize(slot.name, props.locale);
        const required = slot.minQuantity > 0;
        return (
          <fieldset key={slot.id} className="rounded-md border border-line p-[12px]">
            <legend className="font-medium">
              {slotName}
              {required ? (
                <span className="text-muted">
                  {' '}
                  ({props.labels.requiredSlot})
                </span>
              ) : null}
            </legend>
            <label htmlFor={`slot-${slot.id}-option`} className="block">
              {slotName}
              <select
                id={`slot-${slot.id}-option`}
                name={`slot_${slot.id}_product`}
                className="mt-1 w-full rounded-sm border border-line px-[8px] py-[6px]"
                {...(required ? { required: true } : {})}
              >
                <option value="">—</option>
                {slot.options.map((opt) =>
                  opt.product.variants ? (
                    <optgroup key={opt.id} label={opt.product.name}>
                      {opt.product.variants.map((variant) => (
                        <option key={variant.id} value={`${opt.product.id}:${variant.id}`}>
                          {`${opt.product.name} — ${setMemberVariantName(variant, opt.product.variantAxes, props.locale)}`}
                        </option>
                      ))}
                    </optgroup>
                  ) : (
                    <option key={opt.id} value={opt.product.id}>
                      {opt.product.name}
                    </option>
                  ),
                )}
              </select>
            </label>
            <label htmlFor={`slot-${slot.id}-quantity`} className="mt-2 block">
              <input
                id={`slot-${slot.id}-quantity`}
                name={`slot_${slot.id}_qty`}
                type="number"
                min={String(slot.minQuantity)}
                max={String(slot.maxQuantity)}
                defaultValue={String(Math.max(slot.minQuantity, 1))}
                className="w-[6rem] rounded-sm border border-line px-[8px] py-[6px]"
              />
            </label>
          </fieldset>
        );
      })}
      <button
        type="submit"
        className="b2b-cta"
        {...(hasRequiredSlot ? { 'aria-disabled': 'true' } : {})}
      >
        {props.labels.addToCart}
      </button>
    </form>
  );
}
