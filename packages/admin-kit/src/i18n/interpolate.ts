// `{name}`-style placeholder substitution — feature 019 / research §R2.
//
// Since spec 206 the one implementation is the shared message format in
// `@endora-commerce/contracts` (`formatPlain`): placeholders are filled in one
// pass, a value is never re-scanned, a missing one stays visible as `{name}`,
// and formatting tags are dropped with their text kept.

import { formatPlain } from '@endora-commerce/contracts';

/**
 * @deprecated Translate through `t()`, `tPlural()` or `tRich()`; to fill a
 * template you already hold, use `formatPlain` from `@endora-commerce/contracts`.
 */
export function interpolate(
  template: string,
  params?: Record<string, string | number>,
): string {
  return formatPlain(template, params);
}
