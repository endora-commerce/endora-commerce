/**
 * A whole `http` or `https` address with no user name, password, whitespace or
 * backslash: the authority holds no `@`, `\` or whitespace, and the rest no
 * whitespace or backslash.
 *
 * Shared inside this package by `httpUrlSchema` (`product-scoped-values.ts`)
 * and `webAddressHref` (`custom-fields.ts`), so the two cannot drift apart. It
 * is a module of its own rather than an export of either: `custom-fields.ts`
 * importing `product-scoped-values.ts` would close an import cycle through
 * `catalog.ts`. Not re-exported from the package index.
 */
export const HTTP_URL_PATTERN = /^https?:\/\/[^\s/?#\\@]+(?:[/?#][^\s\\]*)?$/i;
