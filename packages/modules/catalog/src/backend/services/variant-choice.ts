import type { CatalogAttributeView, ProductVariantAxis } from '@endora-commerce/contracts';
import { textIn } from './variant-description.js';
import { isMissing, textOf } from './variant-values.js';

type Axis = Pick<CatalogAttributeView, 'key' | 'label' | 'labelDefault' | 'valueType' | 'options'>;
type Values = Readonly<Record<string, unknown>>;

/** Issue #377 — a variant's value on each axis it has one on, as the text its {@link ProductVariantAxis} option has. */
export function variantAxisValues(axes: readonly Axis[], values: Values): Record<string, string> {
  return Object.fromEntries(axes.flatMap(({ key }) => (isMissing(values[key]) ? [] : [[key, textOf(values[key])]])));
}

/**
 * Issue #377 — what a buyer chooses a variant by: the axes in the attribute set's order, each with
 * the values that `offered` variants have. An option is in the attribute's own order and has its
 * label in `language`; any other value is in ascending order and has none, the shop formats it.
 */
export function variantAxesToChoose(
  axes: readonly Axis[],
  offered: ReadonlyArray<{ variantAttributeValues: Values }>,
  language: string,
): ProductVariantAxis[] {
  return axes.map((axis) => {
    const ordered = [...axis.options].sort((a, b) => a.sortOrder - b.sortOrder);
    const rank = new Map(ordered.map((option, index) => [option.value, index]));
    const label = (value: string): string => {
      const option = ordered[rank.get(value) ?? -1];
      return option ? textIn(option.label, option.labelDefault || option.value, language) : value;
    };
    const stored = new Map<string, unknown>();
    for (const { variantAttributeValues: values } of offered) {
      if (!isMissing(values[axis.key])) stored.set(textOf(values[axis.key]), values[axis.key]);
    }
    const hasOptions = ordered.length > 0;
    const parts = (value: unknown): string[] =>
      (Array.isArray(value) ? value : [value]).map(String).sort((a, b) => rankOf(a) - rankOf(b));
    const rankOf = (value: string): number => rank.get(value) ?? Number.MAX_SAFE_INTEGER;
    const before = ([textA, a]: [string, unknown], [textB, b]: [string, unknown]): number => {
      const byRank = hasOptions ? rankOf(parts(a)[0]!) - rankOf(parts(b)[0]!) : 0;
      if (byRank !== 0) return byRank;
      if (typeof a === 'number' && typeof b === 'number') return a - b;
      return textA < textB ? -1 : 1;
    };
    return {
      key: axis.key,
      label: textIn(axis.label, axis.labelDefault || axis.key, language),
      valueType: axis.valueType,
      options: [...stored].sort(before).map(([value, original]) => ({
        value,
        label: hasOptions ? parts(original).map(label).join(', ') : null,
      })),
    };
  });
}
