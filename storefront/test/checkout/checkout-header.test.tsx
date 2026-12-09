import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { REFERENCE_BRAND_NAME } from '../../lib/theme/reference-brand';

let locale = 'en-US';
let shopName = '';

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale, ctx: {} }),
}));

vi.mock('../../lib/api/shop', () => ({
  getShopInfo: async () => ({
    name: shopName,
    address: '',
    contactEmail: '',
    supportEmail: '',
    phone: '',
    logoUrl: null,
    socialProfiles: [],
  }),
}));

const { CheckoutHeader, CheckoutHeaderView } = await import('../../components/checkout/CheckoutHeader');

/**
 * Feature 036 (US5) — on /checkout* routes the layout swaps the full
 * storefront header for a logo-only minimal header. The root layout's
 * pathname-based branch is integration-level; this test locks the minimal
 * header's output shape. Issue #2386 — the brand is the configured shop name,
 * with the reference name only as fallback.
 */
describe('CheckoutHeader (minimal chrome)', () => {
  it('renders a single banner with a brand link to the home page', () => {
    const html = renderToString(
      <CheckoutHeaderView locale="en-US" brandName={REFERENCE_BRAND_NAME} />,
    );
    expect(html).toContain('role="banner"');
    expect(html).toContain('href="/"');
    expect(html).toContain(REFERENCE_BRAND_NAME);
  });

  it('contains no navigation, search, megamenu, or cart-icon affordances', () => {
    const html = renderToString(
      <CheckoutHeaderView locale="en-US" brandName={REFERENCE_BRAND_NAME} />,
    );
    expect(html).not.toMatch(/<nav\b/);
    expect(html.toLowerCase()).not.toContain('search');
    expect(html.toLowerCase()).not.toContain('megamenu');
    expect(html.toLowerCase()).not.toContain('cart');
  });

  it('shows the configured shop name in the link and its aria-label', () => {
    const html = renderToString(
      <CheckoutHeaderView locale="en-US" brandName="Acme Tools" />,
    );
    expect(html).toContain('>Acme Tools<small>');
    expect(html).toContain('aria-label="Acme Tools — home page"');
    expect(html).not.toContain(`>${REFERENCE_BRAND_NAME}<`);
  });

  // Issue #85 — the tagline and the link's name are the page's language; the brand is not translated.
  it.each([
    ['en-US', 'aria-label="Industria — home page"', 'B2B · Industrial components'],
    ['pl-PL', 'aria-label="Industria — strona główna"', 'B2B · Komponenty przemysłowe'],
  ])('speaks %s, read from the request', async (requestLocale, label, tagline) => {
    locale = requestLocale;
    shopName = '';
    const html = renderToString(<>{await CheckoutHeader()}</>);
    expect(html).toContain(label);
    expect(html).toContain(tagline);
    expect(html).toContain('>IN<');
    if (requestLocale === 'en-US') expect(html).not.toMatch(/[ąćęłńóśźż]/i);
  });

  it('reads the configured shop name from shop-info and trims it (issue #2386)', async () => {
    locale = 'en-US';
    shopName = '  Endora Tools  ';
    const html = renderToString(<>{await CheckoutHeader()}</>);
    expect(html).toContain('>Endora Tools<small>');
    expect(html).toContain('aria-label="Endora Tools — home page"');
    expect(html).not.toContain(`>${REFERENCE_BRAND_NAME}<`);
  });

  it('falls back to the reference brand when shop-info has no name', async () => {
    locale = 'en-US';
    shopName = '   ';
    const html = renderToString(<>{await CheckoutHeader()}</>);
    expect(html).toContain(`>${REFERENCE_BRAND_NAME}<small>`);
    expect(html).toContain(`aria-label="${REFERENCE_BRAND_NAME} — home page"`);
  });
});
