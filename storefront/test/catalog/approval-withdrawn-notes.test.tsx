// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompareAddToCartButton } from '../../components/CompareAddToCartButton';
import { ProductCardActions } from '../../components/ProductCardActions';

/**
 * Issue #3633 — a product added to an approved cart from a product card or from
 * the comparison withdraws the approval, and the page says so where the buyer
 * is. Any other add says only what it always did.
 */
const abilities = { editCart: true, requestQuotes: true, editShoppingLists: true };
let answer: { ok: true; approvalWithdrawn?: true } = { ok: true };

vi.mock('../../lib/actions/cart', () => ({
  addProductToCartAction: async () => answer,
  getProductCardStateAction: async () => ({
    buttons: { showAddToCart: true, showAddToShoppingList: false, showAddToQuote: false },
    abilities,
  }),
}));
vi.mock('../../lib/actions/shoppingList', () => ({}));
vi.mock('../../lib/shoppingListMembership', () => ({
  invalidateShoppingListMembership: () => undefined,
  loadShoppingListMembership: async () => ({ listId: null, byLine: new Map() }),
  membershipKey: (productId: string) => productId,
}));
vi.mock('../../lib/i18n/localized-link', () => ({
  LocalizedLink: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
  useLocalizedPath: () => (path: string) => path,
}));

const SENTENCE = {
  'en-US': 'Your cart was changed after it was approved, so the approval was withdrawn. Send it for approval again.',
  'pl-PL': 'Twój koszyk zmienił się po akceptacji, więc akceptacja została wycofana. Wyślij go do akceptacji ponownie.',
} as const;
type Locale = keyof typeof SENTENCE;

const SURFACES: Array<[string, (locale: Locale) => ReactNode]> = [
  [
    'a product card',
    (locale) => (
      <ProductCardActions
        productId="p-1"
        productSlug="drill"
        productName="Drill"
        buyable
        locale={locale}
        presence={{ shoppingLists: false, quoteRequests: false, comparisons: false }}
      />
    ),
  ],
  ['the comparison', (locale) => <CompareAddToCartButton productId="p-1" locale={locale} />],
];

describe.each(SURFACES)('%s', (_name, surface) => {
  let host: HTMLElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  async function add(locale: Locale): Promise<void> {
    await act(async () => root.render(surface(locale)));
    await act(async () => host.querySelector('button')!.click());
  }

  it.each(['en-US', 'pl-PL'] as const)('says that the add withdrew the approval, in %s', async (locale) => {
    answer = { ok: true, approvalWithdrawn: true };
    await add(locale);
    const said = [...document.querySelectorAll('[role="status"]')].map((status) => status.textContent);
    expect(said.join()).toContain(SENTENCE[locale]);
  });

  it('says nothing about approval after any other add', async () => {
    answer = { ok: true };
    await add('en-US');
    expect(document.body.textContent).not.toContain('approv');
  });
});
