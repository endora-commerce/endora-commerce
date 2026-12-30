import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ShoppingList } from '../../../lib/api/shopping-lists';
import { POLISH_DIACRITIC, visibleText } from './text';
import { encodeConversionSkips } from '../../../lib/batchReport';
import { membershipKey } from '../../../lib/shoppingListMembership';

/**
 * Issue #85 — the shopping-list pages and their controls render the shop's
 * language: the overview, the detail with its counted conversion sentences
 * (Polish has three forms: 1 / 2–4 / 5+), the clear and delete dialogs and the
 * PDP's list heart, in `en-US` and `pl-PL`.
 *
 * The clear and delete dialogs are `ModalDialog`s (issue #804), whose content
 * is in the markup on first paint, closed. The heart's menu only opens after a
 * click, and the storefront harness is server-render only, so `useState` is
 * seeded for those renders (`seedState`): each `useState` call takes the next
 * seeded value instead of its initial one. `createPortal` renders in place, so
 * a portalled menu's markup is in the string.
 */

let locale = 'en-US';
let seeded: unknown[] = [];

function seedState(...values: unknown[]): void {
  seeded = values;
}

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useState: <S,>(initial: S | (() => S)) => actual.useState(seeded.length > 0 ? (seeded.shift() as S) : initial),
  };
});
vi.mock('react-dom', async () => {
  const actual = await vi.importActual<typeof import('react-dom')>('react-dom');
  return { ...actual, createPortal: (node: React.ReactNode) => node };
});

const list: ShoppingList = {
  id: 'l1',
  organizationId: 'org-1',
  customerAccountId: 'acc-1',
  name: 'Site A',
  isDefault: false,
  items: [
    { id: 'i1', productId: 'p1', variantId: 'v1234567890', quantity: 4, note: null },
  ] as ShoppingList['items'],
  createdAt: '2026-10-01T10:00:00.000Z',
  updatedAt: '2026-10-01T10:00:00.000Z',
};

let lists: ShoppingList[] = [];
let detailList: ShoppingList = list;

// Offline (170 WP-10): the page reads the member's role through `/api/v1/me`; answered here
// for a member whose role allows every commerce action, so the page renders as it always did.
vi.mock('../../../lib/api/account', () => ({
  getMe: async () => ({
    customerAccount: {
      organizationRole: { id: 'role-admin', kind: 'administrator', name: 'Administrator' },
      permissions: [
        'carts.create',
        'quote_requests.create',
        'shopping_lists.create',
        'shopping_lists.convert',
      ],
    },
    organization: null,
    impersonation: null,
  }),
}));
vi.mock('../../../lib/session', () => ({ getSessionCookie: async () => 'session-cookie' }));
vi.mock('../../../lib/server-context', () => ({
  getServerContext: async () => ({ locale, ctx: {} }),
}));
vi.mock('../../../lib/api/shopping-lists', () => ({
  listShoppingLists: async () => lists,
  createShoppingList: async () => list,
  deleteShoppingList: async () => undefined,
  setDefaultShoppingList: async () => undefined,
  getShoppingList: async () => detailList,
  clearShoppingListItems: async () => undefined,
  convertShoppingListToCart: async () => ({ added: 0, skipped: [] }),
  convertShoppingListToRfq: async () => ({ rfqId: 'r', added: 0, skipped: [] }),
  removeShoppingListItem: async () => undefined,
  updateShoppingList: async () => undefined,
}));
/** The cart the page reads after an add: one that lost its approval to it, when `true` (issue #3633). */
let approvalWithdrawn = false;
vi.mock('../../../lib/api/cart', async (actual) => ({
  ...(await actual<typeof import('../../../lib/api/cart')>()),
  getCart: async () => ({
    cart: approvalWithdrawn
      ? { primaryCta: 'submit_for_approval', approvalReturn: { cause: 'cart_changed', returnedAt: '2026-12-28T09:00:00.000Z' } }
      : { primaryCta: 'submit_for_approval', approvalReturn: null },
  }),
}));
vi.mock('../../../lib/api/catalog', () => ({
  getProductBySlug: async () => ({
    name: 'Bolt',
    sku: 'BOLT-1',
    slug: 'bolt',
    variants: [{ id: 'v1234567890', sku: 'BOLT-1-M8', values: { size: 'm8' } }],
    variantAxes: [{ key: 'size', label: locale === 'pl-PL' ? 'Rozmiar' : 'Size', valueType: 'select', options: [{ value: 'm8', label: 'M8' }] }],
  }),
}));
vi.mock('../../../lib/actions/shoppingList', () => ({
  addToDefaultListAction: async () => ({ ok: true }),
  addToListAction: async () => ({ ok: true }),
  listShoppingListsAction: async () => ({ lists: [] }),
  removeFromDefaultListAction: async () => ({ ok: true }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));

const noop = async (): Promise<void> => undefined;

async function renderDetail(sp: Record<string, string> = {}): Promise<string> {
  const { default: Page } = await import('../../../app/(account)/shopping-lists/[id]/page');
  const tree = await Page({ params: Promise.resolve({ id: '00000000-0000-4000-8000-0000000000f1' }), searchParams: Promise.resolve(sp) });
  return visibleText(renderToString(<>{tree}</>));
}

beforeEach(() => {
  seeded = [];
  lists = [];
  detailList = list;
  approvalWithdrawn = false;
});

describe('shopping-list overview — the shop language (issue #85)', () => {
  it('renders the overview in both languages', async () => {
    const { default: Page } = await import('../../../app/(account)/shopping-lists/page');
    lists = [{ ...list, isDefault: true }, { ...list, id: 'l2', name: 'Site B' }];
    locale = 'en-US';
    const en = visibleText(renderToString(<>{await Page({ searchParams: Promise.resolve({}) })}</>));
    expect(en).toContain('Shopping lists');
    expect(en).toContain('Create a new list');
    expect(en).toContain('Name Items Updated Default');
    expect(en).toContain('Set as default');
    expect(en).toContain('Delete');
    expect(en).not.toMatch(POLISH_DIACRITIC);
    locale = 'pl-PL';
    const pl = visibleText(renderToString(<>{await Page({ searchParams: Promise.resolve({}) })}</>));
    expect(pl).toContain('Listy zakupów');
    // Issue #751 — the column holds the list's name, not a person's.
    expect(pl).toContain('Nazwa Pozycje Zaktualizowano Domyślna');
    expect(pl).not.toContain('Imię i nazwisko');
    expect(pl).toContain('Utwórz nową listę');
    expect(pl).toContain('Domyślna');
    expect(pl).toContain('Ustaw jako domyślną');
    expect(pl).toContain('Usuń');
  });

  it('marks each list’s name as a link (issue #1178)', async () => {
    const { default: Page } = await import('../../../app/(account)/shopping-lists/page');
    lists = [{ ...list, id: 'l2', name: 'Site B' }];
    locale = 'en-US';
    const html = renderToString(<>{await Page({ searchParams: Promise.resolve({}) })}</>);
    const anchor = /<a[^>]*href="\/shopping-lists\/l2"[^>]*>/.exec(html)?.[0] ?? '';
    expect(anchor).toMatch(/class="b2b-account__link"/);
  });
});

describe('shopping-list detail — the shop language (issue #85)', () => {
  it('renders the detail in English', async () => {
    locale = 'en-US';
    const text = await renderDetail();
    expect(text).toContain('← All lists');
    expect(text).toContain('List name');
    expect(text).toContain('Product Qty Note');
    expect(text).toContain('SKU: BOLT-1');
    expect(text).toContain('Size: M8');
    expect(text).toContain('Convert all to cart');
    expect(text).toContain('Convert selected to a quote request');
    expect(text).toContain('Clear list');
    expect(text).not.toMatch(POLISH_DIACRITIC);
  });

  it('renders the detail in Polish', async () => {
    locale = 'pl-PL';
    const text = await renderDetail();
    expect(text).toContain('← Wszystkie listy');
    expect(text).toContain('Nazwa listy');
    expect(text).toContain('Produkt Ilość Notatka');
    expect(text).toContain('Rozmiar: M8');
    expect(text).toContain('Dodaj wszystko do koszyka');
    expect(text).toContain('Dodaj zaznaczone do zapytania ofertowego');
    expect(text).toContain('Wyczyść listę');
  });

  it('counts what a cart conversion added and skipped, in each Polish form', async () => {
    locale = 'pl-PL';
    expect(await renderDetail({ cartAdded: '1', cartSkipped: '0' })).toContain('Dodano 1 pozycję do koszyka.');
    expect(await renderDetail({ cartAdded: '3', cartSkipped: '2' })).toContain(
      'Dodano 3 pozycje do koszyka. Pominięto 2 wiersze.',
    );
    expect(await renderDetail({ cartAdded: '5', cartSkipped: '12' })).toContain(
      'Dodano 5 pozycji do koszyka. Pominięto 12 wierszy.',
    );
    expect(await renderDetail({ cartAdded: '22', cartSkipped: '1' })).toContain(
      'Dodano 22 pozycje do koszyka. Pominięto 1 wiersz.',
    );
  });

  it('counts what a cart conversion added and skipped, in English', async () => {
    locale = 'en-US';
    expect(await renderDetail({ cartAdded: '1', cartSkipped: '0' })).toContain('Added 1 item to your cart.');
    expect(await renderDetail({ cartAdded: '3', cartSkipped: '1' })).toContain(
      'Added 3 items to your cart. Skipped 1 row.',
    );
  });

  // Issue #2436 — the English group, with English rules, for a language the catalogue does not ship.
  it('counts what a cart conversion added in English for a locale the catalogue does not ship', async () => {
    locale = 'ja-JP';
    const html = await renderDetail({ cartAdded: '1', cartSkipped: '0' });
    expect(html).toContain('Added 1 item to your cart.');
    expect(html).not.toContain('Added 1 items');
  });

  it('words the quote-request conversion in both languages', async () => {
    locale = 'en-US';
    expect(await renderDetail({ rfqId: 'r1', rfqAdded: '2', rfqSkipped: '1' })).toContain(
      'Added 2 items to your draft quote request. Skipped 1 row. Open the quote request',
    );
    locale = 'pl-PL';
    expect(await renderDetail({ rfqId: 'r1', rfqAdded: '2', rfqSkipped: '5' })).toContain(
      'Dodano 2 pozycje do szkicu zapytania ofertowego. Pominięto 5 wierszy. Otwórz zapytanie ofertowe',
    );
  });

  // Issue #1159 (architect ruling A) — a conversion that added nothing created no quote request:
  // the page says so, neutrally, and links to none.
  it.each([
    ['en-US', 'No items were added to a quote request. Skipped 2 rows.'],
    ['pl-PL', 'Nie dodano żadnej pozycji do zapytania ofertowego. Pominięto 2 wiersze.'],
  ])('says nothing was added to a quote request, and links to none (%s)', async (l, sentence) => {
    locale = l;
    const { default: Page } = await import('../../../app/(account)/shopping-lists/[id]/page');
    const html = renderToString(
      <>{await Page({
        params: Promise.resolve({ id: '00000000-0000-4000-8000-0000000000f1' }),
        searchParams: Promise.resolve({ rfqAdded: '0', rfqSkipped: '2' }),
      })}</>,
    );
    expect(visibleText(html)).toContain(sentence);
    expect(html).not.toContain('/quote-requests/');
    expect(html).toMatch(/<p[^>]*role="status"[^>]*>No items|<p[^>]*role="status"[^>]*>Nie dodano/);
    expect(html).not.toMatch(/b2b-auth__success[^>]*>(No items|Nie dodano)/);
  });
});

// Issue #1161 — the quote-request conversion skips rows for more than one reason; each skipped row
// is named with its own reason, the cart conversion's wording, and none is called archived.
describe('shopping-list detail — why a quote-request conversion skipped a row (issue #1161)', () => {
  const rfqSkips = encodeConversionSkips([
    { itemId: 'i1', productId: 'p1', reason: 'product_not_found' },
    { itemId: 'i2', productId: 'p1', reason: 'variant_unavailable' },
  ]);

  it.each([
    ['en-US', 'Not added to the quote request', ['Bolt (Size: M8) — Product no longer available', 'Bolt — Variant no longer available'], /archived/i],
    ['pl-PL', 'Nie dodano do zapytania ofertowego', ['Bolt (Rozmiar: M8) — Produkt nie jest już dostępny', 'Bolt — Wariant nie jest już dostępny'], /zarchiwizowan/i],
  ])('names each skipped row with its reason (%s)', async (l, heading, rows, archived) => {
    locale = l;
    for (const sp of [
      { rfqId: 'r1', rfqAdded: '1', rfqSkipped: '2', rfqSkips },
      { rfqAdded: '0', rfqSkipped: '2', rfqSkips },
    ]) {
      const text = await renderDetail(sp);
      expect(text).toContain(heading);
      for (const row of rows) expect(text).toContain(row);
      expect(text).not.toMatch(archived);
    }
  });

  it('names an archived row as archived', async () => {
    locale = 'en-US';
    const text = await renderDetail({
      rfqAdded: '0',
      rfqSkipped: '1',
      rfqSkips: encodeConversionSkips([{ itemId: 'i1', productId: 'p1', reason: 'product_archived' }]),
    });
    expect(text).toContain('Bolt (Size: M8) — Product archived');
  });

  it.each([
    ['en-US', 'Bolt (Size: M8) — Out of stock'],
    ['pl-PL', 'Bolt (Rozmiar: M8) — Brak na stanie'],
  ])('names the variant of a sold-out row (#3842) (%s)', async (l, row) => {
    locale = l;
    const itemId = detailList.items[0]!.id;
    const text = await renderDetail({
      cartAdded: '1',
      cartSkipped: '1',
      cartSkips: encodeConversionSkips([{ itemId, productId: detailList.items[0]!.productId, reason: 'out_of_stock' }]),
    });
    expect(text).toContain(row);
  });

  it('drops a hand-made skip list rather than rendering it', async () => {
    locale = 'en-US';
    const text = await renderDetail({ rfqAdded: '0', rfqSkipped: '1', rfqSkips: 'not-a-report' });
    expect(text).toContain('No items were added to a quote request. Skipped 1 row.');
    expect(text).not.toContain('Not added to the quote request');
  });
});

describe('shopping-list dialogs — the shop language (issue #85)', () => {
  beforeEach(() => {
    vi.stubGlobal('document', { body: {} });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('words the clear dialog in both languages', async () => {
    const { ClearListButton } = await import('../../../components/shopping-lists/ClearListButton');
    const en = visibleText(renderToString(<ClearListButton listId="l1" locale="en-US" clearAction={noop} />));
    expect(en).toContain('Clear this list?');
    expect(en).toContain('This removes all items from the list. This action cannot be undone.');
    expect(en).toContain('Cancel');
    const pl = visibleText(renderToString(<ClearListButton listId="l1" locale="pl-PL" clearAction={noop} />));
    expect(pl).toContain('Wyczyścić tę listę?');
    expect(pl).toContain('Tej operacji nie można cofnąć.');
    expect(pl).toContain('Anuluj');
  });

  it('words the delete dialog, with the list name inside the sentence, in both languages', async () => {
    const { DeleteShoppingListButton } = await import(
      '../../../components/shopping-lists/DeleteShoppingListButton'
    );
    const en = visibleText(
      renderToString(<DeleteShoppingListButton listId="l1" listName="Site A" locale="en-US" deleteAction={noop} />),
    );
    expect(en).toContain('Delete this list?');
    expect(en).toContain('Deleting Site A removes the list and all its items.');
    expect(en).toContain('Delete list');
    const pl = visibleText(
      renderToString(<DeleteShoppingListButton listId="l1" listName="Site A" locale="pl-PL" deleteAction={noop} />),
    );
    expect(pl).toContain('Usunąć tę listę?');
    expect(pl).toContain('Usunięcie listy Site A usuwa ją wraz ze wszystkimi pozycjami.');
    expect(pl).toContain('Usuń listę');
  });
});

describe('shopping-list heart — the shop language (issue #85)', () => {
  const twoLists = [
    { id: 'a', name: 'Site A', isDefault: true },
    { id: 'b', name: 'Site B', isDefault: false },
  ];

  it('words the labelled button, its picker and its confirmation in both languages', async () => {
    const { AddToShoppingListButton } = await import('../../../components/AddToShoppingListButton');
    // state, savedLines, lists, menuOpen, addedTo
    seedState('idle', new Set([membershipKey('p1')]), twoLists, true, 'Site B');
    const en = renderToString(
      <AddToShoppingListButton apiBase="" productId="p1" label="Add" locale="en-US" showLabel />,
    );
    expect(en).toContain('aria-label="Remove from shopping list"');
    expect(en).toContain('aria-label="Choose a shopping list"');
    expect(visibleText(en)).toContain('Added to “Site B”');
    expect(visibleText(en)).toContain('default');
    expect(visibleText(en)).not.toMatch(POLISH_DIACRITIC);

    seedState('idle', new Set([membershipKey('p1')]), twoLists, true, 'Site B');
    const pl = renderToString(
      <AddToShoppingListButton apiBase="" productId="p1" label="Dodaj" locale="pl-PL" showLabel />,
    );
    expect(pl).toContain('aria-label="Usuń z listy zakupów"');
    expect(pl).toContain('aria-label="Wybierz listę zakupów"');
    expect(visibleText(pl)).toContain('Dodano do „Site B”');
    expect(visibleText(pl)).toContain('domyślna');
  });

  it('words the icon heart’s failure tooltip in both languages', async () => {
    const { AddToShoppingListButton } = await import('../../../components/AddToShoppingListButton');
    seedState('error');
    expect(
      visibleText(renderToString(<AddToShoppingListButton apiBase="" productId="p1" label="Add" locale="en-US" />)),
    ).toContain('Could not change the list');
    seedState('error');
    expect(
      visibleText(renderToString(<AddToShoppingListButton apiBase="" productId="p1" label="Dodaj" locale="pl-PL" />)),
    ).toContain('Nie udało się zmienić listy');
  });
});

/**
 * Owner ruling on PR #760 (issue #751, 2026-11-05): the list the platform
 * creates for every customer is stored as `Default`; while it is still that
 * untouched default it is named in the shop language on screen. A list the
 * customer renamed keeps their name, and nothing stored changes.
 */
describe('shopping lists — the auto-created default list is named in the shop language (issue #751)', () => {
  // A record id: the detail page answers "not found" for anything else (#752).
  const LD = '00000000-0000-4000-8000-0000000007d1';
  const autoDefault: ShoppingList = { ...list, id: LD, name: 'Default', isDefault: true };

  it.each([
    ['en-US', 'Default'],
    ['pl-PL', 'Domyślna'],
  ])('names it in the overview and on its page (%s)', async (l, name) => {
    const { default: Page } = await import('../../../app/(account)/shopping-lists/page');
    locale = l;
    lists = [autoDefault];
    const html = renderToString(<>{await Page({ searchParams: Promise.resolve({}) })}</>);
    expect(html).toContain(`href="/shopping-lists/${LD}">${name}</a>`);
    detailList = autoDefault;
    const detail = renderToString(
      <>{await (await import('../../../app/(account)/shopping-lists/[id]/page')).default({
        params: Promise.resolve({ id: LD }),
        searchParams: Promise.resolve({}),
      })}</>,
    );
    expect(detail).toContain(`<h1>${name}</h1>`);
  });

  it('keeps the name of a default list the customer renamed, in Polish too', async () => {
    const { default: Page } = await import('../../../app/(account)/shopping-lists/page');
    locale = 'pl-PL';
    lists = [{ ...autoDefault, name: 'Biuro' }];
    const html = renderToString(<>{await Page({ searchParams: Promise.resolve({}) })}</>);
    expect(html).toContain(`href="/shopping-lists/${LD}">Biuro</a>`);
    expect(html).not.toContain('>Domyślna</a>');
  });

  // The marker is the default flag plus the stored name (no column records
  // "never renamed"): a list named `Default` that is not the default is a
  // name like any other.
  it('does not translate a list named "Default" that is not the default one', async () => {
    const { default: Page } = await import('../../../app/(account)/shopping-lists/page');
    locale = 'pl-PL';
    lists = [{ ...autoDefault, isDefault: false }];
    const html = renderToString(<>{await Page({ searchParams: Promise.resolve({}) })}</>);
    expect(html).toContain(`href="/shopping-lists/${LD}">Default</a>`);
  });
});

describe('shopping-list detail — its links look like links (issue #1214)', () => {
  async function raw(sp: Record<string, string> = {}): Promise<string> {
    const { default: Page } = await import('../../../app/(account)/shopping-lists/[id]/page');
    locale = 'en-US';
    const tree = await Page({ params: Promise.resolve({ id: '00000000-0000-4000-8000-0000000000f1' }), searchParams: Promise.resolve(sp) });
    return renderToString(<>{tree}</>).replaceAll('<!-- -->', '');
  }

  it('styles the product link, underlining the name and not the SKU line', async () => {
    const html = await raw();
    const anchor = /<a[^>]*href="\/p\/bolt"[^>]*>[\s\S]*?<\/a>/.exec(html)?.[0] ?? '';
    expect(anchor).toMatch(/^<a class="b2b-account__link b2b-account__link--stacked"/);
    expect(anchor).toMatch(/<span class="font-medium">Bolt<\/span>/);
    expect(anchor).toMatch(/<span class="text-xs text-fg-soft">SKU: BOLT-1<\/span>/);
  });

  it('gives the back link the shared link style at the 44px floor', async () => {
    expect(await raw()).toMatch(
      /<a class="b2b-account__link b2b-account__link--standalone" href="\/shopping-lists">← All lists<\/a>/,
    );
  });

  it('styles the catalogue link inside the empty-list sentence', async () => {
    detailList = { ...list, items: [] };
    expect(await raw()).toMatch(/<a class="b2b-account__link" href="\/catalog">/);
  });

  it('styles the quote-request link inside the conversion notice', async () => {
    const html = await raw({ rfqAdded: '1', rfqId: 'rfq-1' });
    expect(html).toMatch(/<a class="b2b-account__link" href="\/quote-requests\/rfq-1">/);
  });
});

describe('shopping-list detail — lines added to an approved cart (issue #3633)', () => {
  it.each([
    ['en-US', 'Your cart was changed after it was approved, so the approval was withdrawn.'],
    ['pl-PL', 'Twój koszyk zmienił się po akceptacji, więc akceptacja została wycofana.'],
  ])('says in %s that the approval was withdrawn, once a line was added', async (l, sentence) => {
    locale = l;
    expect(await renderDetail({ cartAdded: '2' })).not.toContain(sentence);
    approvalWithdrawn = true;
    expect(await renderDetail({ cartAdded: '2' })).toContain(sentence);
    expect(await renderDetail({ cartAdded: '0' })).not.toContain(sentence);
    expect(await renderDetail()).not.toContain(sentence);
  });
});
