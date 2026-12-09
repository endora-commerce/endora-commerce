import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { priceBookSchema, type PriceBook } from '@endora-commerce/contracts';
import { expectNoAxeViolations } from '../../helpers/axe';
import { BOOKS, IDS, PLATFORM_ADMIN, SALES_REP_ACME } from '../../helpers/price-book-fixtures';
import { adminSession } from '../../helpers/render-with-session';

/**
 * Issue #470 stage 4 — a price book's price history, as a tab of the book page
 * (`?tab=history`, one product's view at `&product=<id>`). It reads the book's
 * own value-change store through the three `price-history` routes: the
 * changes a page at a time, a change's lines on demand, one product's lines.
 * Lines are named as the grid names them, with a fallback for a target gone
 * from the catalogue; organization members by name where the reader may see
 * them, the others counted. An empty history, and the end of a whole one, say
 * from which releases prices (0.111.0) and settings (0.112.0) are recorded.
 */

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: api,
}));

const { mountScreen, currentParams, apiError, primaryActions } = await import('../../helpers/price-book-screen');
const { serveBook, B } = await import('../../helpers/price-book-grid');

const CHANGE_ROWS = '00000000-0000-4000-8000-000004700a01';
const CHANGE_RENAME = '00000000-0000-4000-8000-000004700a02';
const CHANGE_OLD = '00000000-0000-4000-8000-000004700a03';
const GONE_PRODUCT = '00000000-0000-4000-8000-000004700b99';
const VARIANT = '00000000-0000-4000-8000-000004700b51';
const ADMIN = '00000000-0000-4000-8000-000004700c01';

const NO_LABELS = {
  productName: null,
  productSku: null,
  variantLabel: null,
  variantSku: null,
  categoryPath: null,
  attributeLabel: null,
  attributeValueLabel: null,
};
const selection = (s: { productId?: string; variantId?: string; categoryId?: string }) => ({
  variantId: s.variantId ?? null,
  productId: s.productId ?? null,
  categoryId: s.categoryId ?? null,
  attributeKey: null,
  attributeValue: null,
});

const LINES = [
  {
    seq: 0,
    kind: 'changed',
    selection: selection({ productId: IDS.products.P1 }),
    minQuantity: 1,
    maxQuantity: null,
    before: { type: 'fixed', amount: '0.0125' },
    after: { type: 'fixed', amount: '0.0130' },
    labels: { ...NO_LABELS, productName: 'Screws 0200', productSku: 'P1' },
  },
  {
    seq: 1,
    kind: 'added',
    selection: selection({ productId: IDS.products.P1, variantId: VARIANT }),
    minQuantity: 10,
    maxQuantity: 49,
    before: null,
    after: { type: 'amount', amount: '-1.2345' },
    labels: { ...NO_LABELS, productName: 'Screws 0200', productSku: 'P1', variantSku: 'P1-RED', variantLabel: 'Red' },
  },
  {
    seq: 2,
    kind: 'removed',
    selection: selection({ productId: GONE_PRODUCT }),
    minQuantity: 1,
    maxQuantity: null,
    before: { type: 'fixed', amount: '9.5000' },
    after: null,
    labels: NO_LABELS,
  },
  {
    seq: 3,
    kind: 'added',
    selection: selection({ categoryId: IDS.categories.screws }),
    minQuantity: 1,
    maxQuantity: null,
    before: null,
    after: { type: 'percent', percent: '-5.00' },
    labels: { ...NO_LABELS, categoryPath: 'Screws' },
  },
];

const CHANGES = [
  {
    id: CHANGE_ROWS,
    action: 'price_list.rows_replace',
    actor: { kind: 'admin', id: ADMIN, name: 'Ada Admin' },
    at: '2026-12-02T10:00:00.000Z',
    headerBefore: null,
    headerAfter: null,
    lineCount: LINES.length,
  },
  {
    id: CHANGE_RENAME,
    action: 'price_list.update',
    actor: { kind: 'admin', id: ADMIN, name: null },
    at: '2026-12-01T10:00:00.000Z',
    headerBefore: { name: 'Acme screws', audience: { kind: 'organizations', memberIds: [IDS.orgs.Acme], withheldMemberCount: 2 } },
    headerAfter: { name: 'Acme screws 2027', audience: { kind: 'organizations', memberIds: [IDS.orgs.Acme, IDS.orgs.Beta], withheldMemberCount: 0 } },
    lineCount: 0,
  },
];

const OLD = {
  id: CHANGE_OLD,
  action: 'price_list.create',
  actor: { kind: 'system', id: null, name: null },
  at: '2026-11-30T10:00:00.000Z',
  headerBefore: null,
  headerAfter: { name: 'Acme screws', priority: 0, audience: { kind: 'organizations', memberIds: [IDS.orgs.Acme] } },
  lineCount: 0,
};

let book: PriceBook;
let history: { changes: unknown[]; cursor: string | null; failChanges?: Error | undefined; failLines?: Error | undefined };

const historyCalls = (): string[] =>
  api.get.mock.calls.map(([url]) => url as string).filter((url) => url.includes('/price-history'));

function serve(): void {
  serveBook(api, { book, lines: [], products: [] });
  const grid = api.get.getMockImplementation()!;
  api.get.mockImplementation(async (url: string) => {
    const [path, query = ''] = url.split('?');
    const params = new URLSearchParams(query);
    const base = `${B}/${book.id}/price-history`;
    if (path === base) {
      if (history.failChanges) throw history.failChanges;
      if (params.get('cursor') === 'page-2') return { data: [OLD], pagination: { cursor: null, hasMore: false, limit: 50 } };
      return { data: history.changes, pagination: { cursor: history.cursor, hasMore: history.cursor !== null, limit: 50 } };
    }
    if (path === `${base}/${CHANGE_ROWS}/lines`) {
      if (history.failLines) throw history.failLines;
      return { data: LINES, pagination: { cursor: null, hasMore: false, limit: 50 } };
    }
    const product = new RegExp(`^${base}/products/([^/]+)$`).exec(path!);
    if (product) {
      const lines = LINES.filter((l) => l.selection.productId === product[1]).map((l) => ({
        ...l,
        changeId: CHANGE_ROWS,
        at: CHANGES[0]!.at,
        action: CHANGES[0]!.action,
        actor: CHANGES[0]!.actor,
      }));
      return { data: lines, pagination: { cursor: null, hasMore: false, limit: 50 } };
    }
    return grid(url);
  });
}

beforeEach(() => {
  book = priceBookSchema.parse({ ...BOOKS.L2, tierStarts: [1], rowCount: 0 });
  history = { changes: CHANGES, cursor: null };
  serve();
});

async function open(
  query = '?tab=history',
  options: { language?: 'en' | 'pl'; session?: typeof PLATFORM_ADMIN; present?: readonly string[]; absent?: readonly string[] } = {},
) {
  const mounted = mountScreen({
    path: `/price-lists/${book.id}${query}`,
    session: options.session ?? PLATFORM_ADMIN,
    language: options.language ?? 'en',
    present: options.present ?? [],
    absent: options.absent ?? [],
  });
  await screen.findByRole('heading', { level: 1, name: book.name });
  return mounted;
}

describe('price history — reaching it', () => {
  it('is the third tab of the book, and the header’s history link opens it rather than the audit log', async () => {
    await open('');
    const tabs = within(screen.getByRole('tablist', { name: 'Price book sections' })).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Settings', 'Prices', 'Price history']);
    const link = screen.getByRole('link', { name: 'Price history' });
    expect(link).toHaveAttribute('href', `/price-lists/${book.id}?tab=history`);
    expect(document.querySelector('a[href^="/audit-log"]')).toBeNull();
  });

  it('reads nothing until the tab is opened', async () => {
    const user = userEvent.setup();
    await open('');
    expect(historyCalls()).toEqual([]);
    await user.click(screen.getByRole('tab', { name: 'Price history' }));
    expect(currentParams().get('tab')).toBe('history');
    expect(await screen.findByRole('heading', { level: 3, name: 'Prices changed' })).toBeInTheDocument();
    expect(historyCalls()).toEqual([`${B}/${book.id}/price-history`]);
  });
});

describe('price history — the book’s changes', () => {
  it('lists each change newest first with its action, actor and time, and what changed in the settings', async () => {
    const { container } = await open();
    const headings = await screen.findAllByRole('heading', { level: 3 });
    expect(headings.map((h) => h.textContent)).toEqual(['Prices changed', 'Settings changed']);
    expect(screen.getByText('Ada Admin')).toBeInTheDocument();
    // An administrator the store names by id only, as the kit says it.
    expect(screen.getByText('A former administrator')).toBeInTheDocument();
    const rename = headings[1]!.closest('li')!;
    expect(within(rename).getByText('Name')).toBeInTheDocument();
    expect(within(rename).getByText('Acme screws')).toBeInTheDocument();
    expect(within(rename).getByText('Acme screws 2027')).toBeInTheDocument();
    // Members by name where the reader may see them (one more read); the others counted, never named.
    expect(await within(rename).findByText('Organizations: Acme B2B (demo), 2 more outside your reach')).toBeInTheDocument();
    expect(within(rename).getByText('Organizations: Acme B2B (demo), Beta')).toBeInTheDocument();
    expect(within(rename).queryByRole('button', { name: /price lines/ })).toBeNull();
    // A history has no primary action of its own.
    expect(primaryActions(container)).toEqual([]);
  });

  it('says what the history does not hold, as plain text to a reader without the audit log', async () => {
    await open();
    expect(await screen.findByText('Price values only. Status, channels and dates are in the audit log.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'audit log' })).toBeNull();
  });

  describe('the hint’s audit-log link', () => {
    const AUDITOR = adminSession({
      permissions: ['price_lists:read', 'price_lists:write', 'catalog:read', 'audit_log:read'],
      roleName: 'Platform admin',
    });
    const hint = (): HTMLElement =>
      screen.getByText((_, element) => element?.tagName === 'P' && element.textContent === 'Price values only. Status, channels and dates are in the audit log.');

    it('links "audit log" to the audit log filtered to this book for a reader of it', async () => {
      await open('?tab=history', { session: AUDITOR, present: ['audit_logs'] });
      await screen.findByRole('heading', { level: 3, name: 'Prices changed' });
      const link = within(hint()).getByRole('link', { name: 'audit log' });
      expect(link).toHaveAttribute('href', `/audit-log?objectType=price_list&objectId=${book.id}`);
      // Secondary: a plain text link, not a button.
      expect(link.className).not.toMatch(/(^|\s)bg-primary(\s|$)/);
    });

    it('is plain text when the audit log is switched off, whatever the reader’s permissions', async () => {
      await open('?tab=history', { session: AUDITOR, absent: ['audit_logs'] });
      await screen.findByRole('heading', { level: 3, name: 'Prices changed' });
      expect(within(hint()).queryByRole('link')).toBeNull();
    });

    it('is in Polish for a Polish administrator', async () => {
      await open('?tab=history', { session: AUDITOR, present: ['audit_logs'], language: 'pl' });
      await screen.findByRole('heading', { level: 3, name: 'Zmieniono ceny' });
      expect(screen.getByRole('link', { name: 'dzienniku audytu' })).toHaveAttribute(
        'href',
        `/audit-log?objectType=price_list&objectId=${book.id}`,
      );
    });
  });

  it('shows a change’s lines on demand, named as the grid names them, amounts as stored', async () => {
    const user = userEvent.setup();
    await open();
    const toggle = await screen.findByRole('button', { name: 'Show price lines (4)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(historyCalls()).toEqual([`${B}/${book.id}/price-history`]);
    await user.click(toggle);
    const table = await screen.findByRole('table', { name: 'Price lines of this change' });
    expect(screen.getByRole('button', { name: 'Hide price lines (4)' })).toHaveAttribute('aria-expanded', 'true');
    expect(toggle.getAttribute('aria-controls')).toBe(table.closest('[id]')!.id);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent))).toEqual([
      ['Screws 0200Product · P1', 'Changed', 'From 1', '0.0125 PLN', '0.013 PLN'],
      ['P1-REDVariant · Red · Screws 0200', 'Added', '10–49', 'none', '-1.2345 PLN'],
      ['Deleted productProduct', 'Removed', 'From 1', '9.50 PLN', 'none'],
      ['ScrewsCategory', 'Added', 'From 1', 'none', '-5%'],
    ]);
    // A product line opens the product's own history.
    expect(within(rows[0]!).getByRole('link', { name: 'Screws 0200' })).toHaveAttribute(
      'href',
      `/price-lists/${book.id}?tab=history&product=${IDS.products.P1}`,
    );
    expect(within(rows[2]!).getByRole('link', { name: 'Deleted product' })).toHaveAttribute(
      'href',
      `/price-lists/${book.id}?tab=history&product=${GONE_PRODUCT}`,
    );
    expect(within(rows[3]!).queryByRole('link')).toBeNull();
  });

  it('keeps the list when a change’s lines fail, and offers to try again', async () => {
    const user = userEvent.setup();
    history.failLines = await apiError(500, 'INTERNAL', 'Something went wrong.');
    await open();
    await user.click(await screen.findByRole('button', { name: 'Show price lines (4)' }));
    expect(await screen.findByText('The price lines could not be loaded.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Settings changed' })).toBeInTheDocument();
    history.failLines = undefined;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table', { name: 'Price lines of this change' })).toBeInTheDocument();
  });

  it('reads earlier changes by the cursor, under the ones already shown, then says the history is whole', async () => {
    const user = userEvent.setup();
    history.cursor = 'page-2';
    await open();
    await user.click(await screen.findByRole('button', { name: 'Show earlier changes' }));
    expect(await screen.findByRole('heading', { level: 3, name: 'Price book created' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Prices changed',
      'Settings changed',
      'Price book created',
    ]);
    expect(historyCalls()).toEqual([`${B}/${book.id}/price-history`, `${B}/${book.id}/price-history?cursor=page-2`]);
    expect(screen.getByText('System')).toBeInTheDocument();
    expect(screen.getByText('This is the whole price history. Prices are recorded from release 0.111.0 on, settings from 0.112.0.')).toBeInTheDocument();
  });

  it('says from which release prices are recorded when nothing is', async () => {
    history.changes = [];
    await open();
    expect(await screen.findByText('No price changes recorded yet. Prices are recorded from release 0.111.0 on, settings from 0.112.0.')).toBeInTheDocument();
  });

  it('says it could not load, and loads again on request', async () => {
    const user = userEvent.setup();
    history.failChanges = await apiError(500, 'INTERNAL', 'The price history could not be read.');
    await open();
    expect(await screen.findByText('The price history could not be read.')).toBeInTheDocument();
    history.failChanges = undefined;
    // The kit's own retry, as every record history words it.
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { level: 3, name: 'Prices changed' })).toBeInTheDocument();
  });

  it('passes the accessibility rules with a change’s lines open', async () => {
    const user = userEvent.setup();
    const { container } = await open();
    await user.click(await screen.findByRole('button', { name: 'Show price lines (4)' }));
    await screen.findByRole('table', { name: 'Price lines of this change' });
    await expectNoAxeViolations(container);
  });

  it('is in Polish for a Polish administrator', async () => {
    const user = userEvent.setup();
    await open('?tab=history', { language: 'pl' });
    expect(await screen.findByRole('heading', { level: 3, name: 'Zmieniono ceny' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Historia cen' })).toHaveAttribute('aria-selected', 'true');
    await user.click(screen.getByRole('button', { name: 'Pokaż linie cen (4)' }));
    const table = await screen.findByRole('table', { name: 'Linie cen tej zmiany' });
    expect(within(table).getByText('Usunięty produkt')).toBeInTheDocument();
    expect(within(table).getByText('0,0125 PLN')).toBeInTheDocument();
  });

  it('is there for a reader who may not change the book', async () => {
    await open('?tab=history', { session: SALES_REP_ACME });
    expect(await screen.findByRole('heading', { level: 3, name: 'Prices changed' })).toBeInTheDocument();
  });
});

describe('price history — one product', () => {
  it('lists the product’s own and its variants’ lines, each with its change’s actor and time', async () => {
    const { container } = await open(`?tab=history&product=${IDS.products.P1}`);
    expect(await screen.findByRole('heading', { level: 2, name: 'Price history of Screws 0200' })).toBeInTheDocument();
    expect(historyCalls()).toEqual([`${B}/${book.id}/price-history/products/${IDS.products.P1}`]);
    const entries = screen.getAllByRole('heading', { level: 3 });
    expect(entries.map((h) => h.textContent)).toEqual(['Screws 0200', 'P1-RED']);
    const first = entries[0]!.closest('li')!;
    expect(within(first).getByText('Prices changed')).toBeInTheDocument();
    expect(within(first).getByText('Ada Admin')).toBeInTheDocument();
    expect(within(first).getByText('From 1')).toBeInTheDocument();
    expect(within(first).getByText('0.0125 PLN')).toBeInTheDocument();
    expect(within(first).getByText('0.013 PLN')).toBeInTheDocument();
    const back = screen.getByRole('link', { name: 'All price changes' });
    expect(back).toHaveAttribute('href', `/price-lists/${book.id}?tab=history`);
    await expectNoAxeViolations(container);
  });

  it('names a product gone from the catalogue with the fallback, and shows its lines', async () => {
    await open(`?tab=history&product=${GONE_PRODUCT}`);
    expect(await screen.findByRole('heading', { level: 2, name: 'Price history of Deleted product' })).toBeInTheDocument();
    expect(screen.getByText('9.50 PLN')).toBeInTheDocument();
    expect(screen.getByText('Removed')).toBeInTheDocument();
  });

  it('says when the product has no recorded price changes in this book', async () => {
    await open(`?tab=history&product=${IDS.products.P3}`);
    expect(await screen.findByText('No price changes of this product are recorded in this book. Prices are recorded from release 0.111.0 on.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Price history of this product' })).toBeInTheDocument();
  });

  it('goes back to every change of the book', async () => {
    const user = userEvent.setup();
    await open(`?tab=history&product=${IDS.products.P1}`);
    await user.click(await screen.findByRole('link', { name: 'All price changes' }));
    await waitFor(() => expect(currentParams().get('product')).toBeNull());
    expect(currentParams().get('tab')).toBe('history');
    expect(await screen.findByRole('heading', { level: 3, name: 'Settings changed' })).toBeInTheDocument();
  });
});
