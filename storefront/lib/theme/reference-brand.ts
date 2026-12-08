/**
 * The reference theme's demo brand, "Industria" (issue #85).
 *
 * A brand is a name, not copy: it reads the same in every language, so it is
 * not in the message catalogue. It is written once here, for the header, the
 * footer and the home page, and a deployment's own theme replaces it.
 *
 * Surfaces that name the *shop* (checkout chrome, issue #2386) take the
 * configured `shop.name` first and fall back to this only when that setting
 * is empty — see {@link resolveStorefrontBrandName}.
 */
export const REFERENCE_BRAND_NAME = 'Industria';

/** The two-letter mark on the brand's tile. */
export const REFERENCE_BRAND_MARK = 'IN';

/**
 * The name shown for the shop on storefront chrome.
 *
 * Prefer the configured shop name (`shop.name` via shop-info). Empty or
 * whitespace-only values keep the reference brand so a fresh instance still
 * has a visible mark (issue #2386).
 */
export function resolveStorefrontBrandName(configuredName: string | null | undefined): string {
  const trimmed = configuredName?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : REFERENCE_BRAND_NAME;
}
