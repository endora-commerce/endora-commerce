/** Below this number a country is pinned; the shipped dictionary numbers every country but the default from here up. */
const PINNED_BELOW = 100;

/**
 * The order of a list a buyer chooses a country from: the countries the operator pinned
 * (an order number below {@link PINNED_BELOW}) first, the others by name in the page's
 * language. The shipped numbers above it follow the English names, so they order no other
 * language.
 */
export function countriesInOrder<T extends { label: string; sortOrder: number }>(
  countries: readonly T[],
  locale: string | undefined,
): T[] {
  const rank = (country: T): number => Math.min(country.sortOrder, PINNED_BELOW);
  return [...countries].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label, locale));
}
