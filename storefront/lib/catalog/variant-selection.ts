import type { ProductVariant, ProductVariantAxis } from '@endora-commerce/contracts';

/**
 * Which variant of a product the address chooses (issue #377).
 *
 * `?variant=<sku>` names one. A choice that is not complete yet is `?opt.<axis>=<value>`, sent by the
 * form of the picker together with `was.<axis>`, the choice the form was opened with: what differs is
 * what the buyer just chose, and it wins over an older choice that no variant has together with it.
 * An axis or a value the product does not have is ignored.
 */
export type SearchQuery = Readonly<Record<string, string | string[] | undefined>>;

export const optionParam = (axisKey: string): string => `opt.${axisKey}`;
export const previousParam = (axisKey: string): string => `was.${axisKey}`;

/** Whether the address holds a choice in progress: not a page of its own for a search engine. */
export const holdsOptions = (query: SearchQuery): boolean => Object.keys(query).some((key) => key.startsWith('opt.'));

export interface SelectionOption {
  value: string;
  label: string | null;
  chosen: boolean;
  /** The variants with this option and the choices on the other axes; none: it does not exist together with them. */
  variants: ProductVariant[];
}

export interface SelectionAxis extends Omit<ProductVariantAxis, 'options'> {
  options: SelectionOption[];
  chosen: SelectionOption | null;
}

export interface VariantSelection {
  axes: SelectionAxis[];
  /** The variant that is bought; `null` while the choice is not complete. */
  variant: ProductVariant | null;
  /** The variants the choice leaves. */
  fitting: ProductVariant[];
  missing: SelectionAxis[];
  /** The axes whose older choice was taken back, and what was chosen on them. */
  cleared: Array<{ axis: SelectionAxis; option: SelectionOption }>;
  /** `?variant=` names no variant of the product. */
  unknownVariant: boolean;
}

const has = (variant: ProductVariant, choice: ReadonlyMap<string, string>): boolean =>
  [...choice].every(([key, value]) => variant.values?.[key] === value);

/**
 * `null` when the options do not lead to every variant the shop offers: the page lists them instead.
 * A product is without axes then, or none of its variants is complete and its own, so all are offered.
 */
export function resolveSelection(
  product: { variants: readonly ProductVariant[]; variantAxes?: readonly ProductVariantAxis[] | undefined },
  query: SearchQuery,
): VariantSelection | null {
  const axes = product.variantAxes ?? [];
  const offered = product.variants.filter((variant) => variant.offered);
  const reached = new Set(
    offered.flatMap(({ values }) =>
      axes.every(({ key }) => values?.[key] !== undefined) ? [JSON.stringify(axes.map(({ key }) => values?.[key]))] : [],
    ),
  );
  if (axes.length === 0 || offered.length === 0 || reached.size < offered.length) return null;

  const sku = typeof query.variant === 'string' ? query.variant : null;
  const named = sku === null ? null : (product.variants.find((variant) => variant.sku === sku) ?? null);
  const read = (axis: ProductVariantAxis, param: string): string | undefined => {
    const value = query[param];
    return typeof value === 'string' && axis.options.some((option) => option.value === value) ? value : undefined;
  };

  const choice = new Map<string, string>();
  const dropped = new Map<string, string>();
  // The only value there is needs no choosing.
  for (const { key, options } of axes) if (options.length === 1) choice.set(key, options[0]!.value);
  if (named) {
    for (const { key } of axes) {
      const value = named.values?.[key];
      if (value !== undefined) choice.set(key, value);
    }
  } else {
    const asked = axes.flatMap((axis) => {
      const value = read(axis, optionParam(axis.key));
      return value === undefined ? [] : [{ key: axis.key, value, isNew: value !== read(axis, previousParam(axis.key)) }];
    });
    for (const { key, value } of [...asked.filter(({ isNew }) => isNew), ...asked.filter(({ isNew }) => !isNew)]) {
      const next = new Map(choice).set(key, value);
      if (offered.some((variant) => has(variant, next))) choice.set(key, value);
      else dropped.set(key, value);
    }
  }

  const states = axes.map((axis): SelectionAxis => {
    const others = new Map([...choice].filter(([key]) => key !== axis.key));
    const options = axis.options.map((option) => ({
      ...option,
      chosen: choice.get(axis.key) === option.value,
      variants: offered.filter((variant) => has(variant, new Map(others).set(axis.key, option.value))),
    }));
    return { ...axis, options, chosen: options.find(({ chosen }) => chosen) ?? null };
  });
  const complete = axes.every(({ key }) => choice.has(key));
  return {
    axes: states,
    variant: named ?? (complete ? (offered.find((variant) => has(variant, choice)) ?? null) : null),
    fitting: named ? [named] : offered.filter((variant) => has(variant, choice)),
    missing: named ? [] : states.filter(({ key }) => !choice.has(key)),
    cleared: states.flatMap((axis) => {
      const option = axis.options.find(({ value }) => value === dropped.get(axis.key));
      return option ? [{ axis, option }] : [];
    }),
    unknownVariant: sku !== null && named === null,
  };
}

/** The lowest price of `variants` for one piece, and whether another of them costs more; `null`: none has a price. */
export function lowestPrice(
  variants: readonly ProductVariant[],
): { price: { amount: string; currency: string }; varies: boolean } | null {
  const prices = variants.flatMap(({ price }) => (price ? [price] : []));
  const [first, ...rest] = prices;
  if (!first) return null;
  const price = rest.reduce((low, next) => (Number(next.amount) < Number(low.amount) ? next : low), first);
  return { price, varies: prices.some(({ amount }) => Number(amount) !== Number(price.amount)) };
}
