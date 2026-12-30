import type { ReactNode } from 'react';
import type { ProductVariantAxis, StorefrontProductStock } from '@endora-commerce/contracts';
import {
  optionParam,
  previousParam,
  type SelectionAxis,
  type SelectionOption,
  type VariantSelection,
} from '../lib/catalog/variant-selection';
import { format } from '../lib/i18n/format';
import { tForLocale } from '../lib/i18n/messages';

/** More options than this are a select: two rows of chips on a phone (Hick's law). */
const MOST_CHIPS = 8;

/** An option as the buyer reads it: its label, or its value formatted for the page's language. */
export function optionText(axis: Pick<SelectionAxis, 'valueType'>, option: Pick<SelectionOption, 'value' | 'label'>, locale: string): string {
  if (option.label !== null) return option.label;
  const t = tForLocale(locale);
  if (axis.valueType === 'boolean') return t(option.value === 'true' ? 'product.attributes.boolean.yes' : 'product.attributes.boolean.no');
  if (axis.valueType === 'number') {
    const number = Number(option.value);
    return Number.isFinite(number) ? new Intl.NumberFormat(locale, { maximumFractionDigits: 20 }).format(number) : option.value;
  }
  return option.value;
}

/**
 * A variant by the names of what it is chosen by, `Colour: Red · Size: M`; `null` when no value of it
 * has a name in `axes`. A key or a stored value is never shown in its place: the SKU names it then.
 */
export function variantName(
  variant: { values?: Readonly<Record<string, string>> | undefined },
  axes: readonly ProductVariantAxis[] | undefined,
  locale: string,
): string | null {
  const parts = (axes ?? []).flatMap((axis) => {
    const option = axis.options.find(({ value }) => value === variant.values?.[axis.key]);
    return option ? [`${axis.label}: ${optionText(axis, option, locale)}`] : [];
  });
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * The options a buyer chooses a variant by (issue #377), one group per axis, with what is chosen and
 * what is still to choose below. Rendered on the server inside the form of `VariantChoice`.
 *
 * No option is disabled: arrow keys would skip it and hide the range. One that does not exist with the
 * other choices is crossed out, says so, and choosing it takes the older choice back.
 */
export function VariantOptions({
  selection,
  stock,
  locale,
}: {
  selection: VariantSelection;
  stock: StorefrontProductStock | null;
  locale: string;
}): ReactNode {
  const t = tForLocale(locale);
  const soldOut = new Set((stock?.variants ?? []).flatMap((variant) => (variant.isOutOfStock ? [variant.variantId] : [])));
  const note = (option: SelectionOption): 'none' | 'sold_out' | null =>
    option.variants.length === 0 ? 'none' : option.variants.every(({ id }) => soldOut.has(id)) ? 'sold_out' : null;
  const chosen = selection.axes.flatMap((axis) => (axis.chosen ? [optionText(axis, axis.chosen, locale)] : []));

  return (
    <>
      {selection.unknownVariant ? (
        <p className="m-0 rounded-sm border border-line bg-warn-soft px-[12px] py-[8px] text-[14px] text-warn">
          {t('product.variants.unknown')}
        </p>
      ) : null}
      {selection.axes.map((axis) => {
        const heading = (
          <>
            {axis.label}
            {axis.chosen ? <>: <span className="font-normal text-fg-soft">{optionText(axis, axis.chosen, locale)}</span></> : null}
          </>
        );
        // The only value there is: said, not asked.
        if (axis.options.length <= 1) return axis.chosen ? <p key={axis.key} className="m-0 text-[14px] font-semibold">{heading}</p> : null;
        const name = optionParam(axis.key);
        const previous = axis.chosen ? <input type="hidden" name={previousParam(axis.key)} value={axis.chosen.value} /> : null;
        if (axis.options.length > MOST_CHIPS) {
          return (
            <div key={axis.key} className="flex flex-col gap-2">
              <label htmlFor={`variant-${axis.key}`} className="text-[14px] font-semibold">
                {axis.label}
              </label>
              <select
                id={`variant-${axis.key}`}
                name={name}
                defaultValue={axis.chosen?.value ?? ''}
                className="min-h-touch w-full rounded-sm border border-line bg-surface px-[12px] text-[14px]"
              >
                <option value="">{t('product.variants.choose')}</option>
                {axis.options.map((option) => {
                  const said = note(option);
                  return (
                    <option key={option.value} value={option.value}>
                      {optionText(axis, option, locale)}
                      {said === null ? '' : ` — ${t(said === 'none' ? 'product.variants.notTogether' : 'product.outOfStock')}`}
                    </option>
                  );
                })}
              </select>
              {previous}
            </div>
          );
        }
        return (
          <fieldset key={axis.key} className="m-0 min-w-0 border-0 p-0">
            <legend className="mb-2 p-0 text-[14px] font-semibold">{heading}</legend>
            <div className="flex flex-wrap gap-2">
              {axis.options.map((option) => {
                const said = note(option);
                return (
                  <label
                    key={option.value}
                    className={`relative flex min-h-touch min-w-touch cursor-pointer flex-col items-center justify-center rounded-sm border bg-surface px-[14px] py-[6px] text-[14px] [overflow-wrap:anywhere] has-[:checked]:border-accent has-[:checked]:bg-accent-soft has-[:checked]:font-semibold has-[:checked]:ring-1 has-[:checked]:ring-accent has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${
                      said === 'none' ? 'border-dashed border-line text-muted' : 'border-line text-fg hover:border-accent'
                    }`}
                  >
                    <input type="radio" name={name} value={option.value} defaultChecked={option.chosen} className="sr-only" />
                    <span className={said === 'none' ? 'line-through' : undefined}>{optionText(axis, option, locale)}</span>
                    {said === 'none' ? <span className="sr-only">, {t('product.variants.notTogether')}</span> : null}
                    {said === 'sold_out' ? <span className="text-[11px] font-normal text-muted">{t('product.outOfStock')}</span> : null}
                  </label>
                );
              })}
            </div>
            {axis.options.some((option) => note(option) === 'none') ? (
              <p aria-hidden="true" className="mt-2 mb-0 text-[12px] text-muted">{t('product.variants.crossedOut')}</p>
            ) : null}
            {previous}
          </fieldset>
        );
      })}
      <div role="status" className="flex flex-col gap-1 text-[14px] text-fg-soft">
        {selection.cleared.map(({ axis, option }) => (
          <p key={axis.key} className="m-0 text-warn">
            {format(t('product.variants.cleared'), { axis: axis.label, value: optionText(axis, option, locale) })}
          </p>
        ))}
        {selection.missing.length > 0 ? (
          <p className="m-0">{format(t('product.variants.stillToChoose'), { axes: selection.missing.map(({ label }) => label).join(', ') })}</p>
        ) : null}
        {selection.variant ? (
          <p className="m-0">
            {format(t('product.variants.chosen'), {
              variant: [...chosen, `${t('product.variants.sku')} ${selection.variant.sku}`].join(' · '),
            })}
          </p>
        ) : null}
      </div>
    </>
  );
}
