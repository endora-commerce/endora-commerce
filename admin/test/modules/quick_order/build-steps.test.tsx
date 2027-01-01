import { StrictMode, type ReactElement } from 'react';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #943 — an operator's preview may hold far more lines than one build takes (200). Past 200
 * the on-behalf screen offers *Add the next 200 to cart* in place of *Build cart*: it sends the
 * first 200 lines in preview order, the preview then holds the rest, and the screen says what was
 * added and how many lines remain. Once 200 or fewer remain, *Build cart* is back. A quote request
 * takes up to 1,000 lines, so *Build quote request* sends the whole preview as one request; past
 * 1,000 it waits, described by a notice that says why. The bundle is the module's shipped one.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...a: unknown[]) => getSpy(...a),
      post: (...a: unknown[]) => postSpy(...a),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

/** The two pickers as plain inputs: what they search is not this file's subject. */
vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  const Plain = (props: { id: string; ariaLabel: string; onChange: (v: string | null) => void }): ReactElement => (
    <input id={props.id} aria-label={props.ariaLabel} onChange={(e) => props.onChange(e.target.value || null)} />
  );
  return { ...actual, CustomerPicker: Plain, OrganizationPicker: Plain };
});

const { QuickOrderOnBehalfPage } = await import(
  '../../../../packages/modules/quick_order/src/admin/pages/QuickOrderOnBehalfPage'
);

type Language = 'en' | 'pl';

const REPO_ROOT = resolve(process.cwd(), '..');

function bundle(language: Language): Record<string, string> {
  return JSON.parse(
    readFileSync(join(REPO_ROOT, 'packages/modules/quick_order/i18n', `${language}.json`), 'utf8'),
  ) as Record<string, string>;
}

const ENTRIES: Record<Language, Record<string, string>> = { en: bundle('en'), pl: bundle('pl') };

function tr(language: Language, key: string, params: Record<string, string | number> = {}): string {
  const template = ENTRIES[language][key];
  if (template === undefined) throw new Error(`missing ${language} key ${key}`);
  return template.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name]));
}

const P = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CUSTOMER_ID = '00000000-0000-4000-8000-0000000000c1';
const ORG_ID = '00000000-0000-4000-8000-0000000000a1';

function importOf(lines: number) {
  return {
    recognized: Array.from({ length: lines }, (_, index) => ({
      line: index + 2,
      sku: `SKU-${index}`,
      productId: P(index),
      variantId: null,
      quantity: 1,
    })),
    rejected: [],
    summary: { recognizedCount: lines, rejectedCount: 0, mergedCount: 0, truncated: false },
  };
}
let IMPORT = importOf(450);

type Item = { productId: string; variantId: string | null; quantity: number };

describe.each<Language>(['en', 'pl'])('Quick order on behalf — a large preview in steps (%s)', (language) => {
  const builds: Item[][] = [];
  let report: (items: Item[]) => unknown[] = () => [];

  beforeEach(() => {
    builds.length = 0;
    report = () => [];
    IMPORT = importOf(450);
    getSpy.mockReset();
    postSpy.mockReset();
    getSpy.mockResolvedValue({ data: [] });
    postSpy.mockImplementation((path: string, body: { target: string; items: Item[] }) => {
      if (path === '/api/v1/admin/quick-order/import') return Promise.resolve({ data: IMPORT });
      if (path === '/api/v1/admin/quick-order/build') {
        builds.push(body.items);
        if (body.items.length > (body.target === 'cart' ? 200 : 1000)) return Promise.reject(new Error('more than a build takes'));
        const rejected = report(body.items);
        return Promise.resolve({
          data: { target: body.target, cartId: 'cart-1', addedCount: body.items.length - rejected.length, rejected },
        });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
  });

  async function renderWithPreview(
    access: { permissions: string[]; present: string[] } = { permissions: ['orders:write'], present: ['orders', 'quick_order'] },
  ): Promise<ReturnType<typeof userEvent.setup>> {
    render(
      <TranslationProvider language={language} initialBundle={{ quick_order: ENTRIES[language] }}>
        <StrictMode>
          {withSession(
            <MemoryRouter initialEntries={['/orders/quick-order']}>
              <QuickOrderOnBehalfPage />
            </MemoryRouter>,
            {
              session: adminSession({ permissions: access.permissions }),
              presence: modulePresence({ present: access.present }),
              contributions: [],
            },
          )}
        </StrictMode>
      </TranslationProvider>,
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(tr(language, 'onBehalf.customer.account')), CUSTOMER_ID);
    await user.type(screen.getByLabelText(tr(language, 'onBehalf.customer.organization')), ORG_ID);
    await user.type(screen.getByLabelText(tr(language, 'onBehalf.import.pasteLabel')), 'sku,quantity');
    await user.click(screen.getByRole('button', { name: tr(language, 'onBehalf.import.preview') }));
    await screen.findByText('SKU-0');
    return user;
  }

  const stepName = () => tr(language, 'onBehalf.action.buildCartStep', { count: 200 });

  it('past 200 lines: the step replaces Build cart, described by its notice; the quote request takes them all', async () => {
    const user = await renderWithPreview();
    expect(screen.queryByRole('button', { name: tr(language, 'onBehalf.action.buildCart') })).toBeNull();
    const step = screen.getByRole('button', { name: stepName() });
    expect((step as HTMLButtonElement).disabled).toBe(false);
    const notice = document.getElementById(step.getAttribute('aria-describedby') ?? '');
    expect(notice?.textContent).toBe(tr(language, 'onBehalf.buildLimit.notice', { count: 450, max: 200 }));
    // Issue #943 — a quote request takes up to 1,000 lines: one request, every line.
    const quote = screen.getByRole('button', { name: tr(language, 'onBehalf.action.buildQuoteRequest') }) as HTMLButtonElement;
    expect(quote.disabled).toBe(false);
    expect(quote.hasAttribute('aria-describedby')).toBe(false);
    await user.click(quote);
    await waitFor(() => expect(builds).toHaveLength(1));
    expect(builds[0]).toHaveLength(450);
  });

  it('past 1,000 lines: the quote request waits, and the notice says why', async () => {
    IMPORT = importOf(1001);
    await renderWithPreview();
    const quote = screen.getByRole('button', { name: tr(language, 'onBehalf.action.buildQuoteRequest') }) as HTMLButtonElement;
    expect(quote.disabled).toBe(true);
    const notice = document.getElementById(quote.getAttribute('aria-describedby') ?? '');
    expect(notice?.textContent).toBe(
      `${tr(language, 'onBehalf.buildLimit.notice', { count: 1001, max: 200 })} ${tr(language, 'onBehalf.buildLimit.quote', { quoteMax: 1000 })}`,
    );
    expect(screen.getByRole('button', { name: stepName() })).toBeTruthy();
  }, 60_000);

  it('builds in steps of 200 until the rest fits one build, never sending more than 200', async () => {
    const user = await renderWithPreview();
    await user.click(screen.getByRole('button', { name: stepName() }));
    expect(await screen.findByText(tr(language, 'onBehalf.step.remaining', { count: 250 }))).toBeTruthy();
    expect(screen.queryByText('SKU-0')).toBeNull();
    expect(screen.getByText('SKU-200')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: stepName() })));

    await user.click(screen.getByRole('button', { name: stepName() }));
    expect(await screen.findByText(tr(language, 'onBehalf.step.remaining', { count: 50 }))).toBeTruthy();
    const buildCart = screen.getByRole('button', { name: tr(language, 'onBehalf.action.buildCart') }) as HTMLButtonElement;
    expect(buildCart.disabled).toBe(false);
    await user.click(buildCart);
    await waitFor(() => expect(builds).toHaveLength(3));
    expect(builds.map((items) => items.length)).toEqual([200, 200, 50]);
    expect(new Set(builds.flat().map((item) => item.productId)).size).toBe(450);
  });

  it('a line a step did not add stays, is reported, and is not sent by the next step', async () => {
    report = (items) => [
      { index: 1, productId: items[1]!.productId, variantId: null, quantity: 1, reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' },
      { index: 2, productId: items[2]!.productId, variantId: null, quantity: 1, reason: 'product_not_found' },
    ];
    const user = await renderWithPreview();
    await user.click(screen.getByRole('button', { name: stepName() }));
    const title = await screen.findByText(tr(language, 'onBehalf.build.rejectedTitle'));
    const alert = title.closest('div') as HTMLElement;
    expect(within(alert.parentElement as HTMLElement).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText(tr(language, 'onBehalf.step.remaining', { count: 251 }))).toBeTruthy();
    // SKU-1 stays among the lines; SKU-2 is among the rejected rows, as an unknown SKU.
    expect(screen.getByText('SKU-1')).toBeTruthy();
    expect(screen.getByText('SKU-2,1')).toBeTruthy();

    report = () => [];
    await user.click(screen.getByRole('button', { name: stepName() }));
    await waitFor(() => expect(builds).toHaveLength(2));
    expect(builds[1]!.map((item) => item.productId)).not.toContain(P(1));
    expect(builds[1]![0]!.productId).toBe(P(200));
  });

  /**
   * Coordinator ruling (b) — the customer's cart holds at most 200 different products. A line the
   * full cart refuses is not listed and not left out: it stays on the preview for the next step,
   * and the screen says once, in the operator's words, that the cart is full, with a link to the
   * customer's cart for an operator who may open it.
   */
  const capRefused = (items: Item[], from: number) =>
    items.slice(from).map((item, offset) => ({
      index: from + offset,
      productId: item.productId,
      variantId: null,
      quantity: 1,
      reason: 'refused',
      code: 'CART_LINE_CAP_EXCEEDED',
    }));
  const cartFull = () => tr(language, 'onBehalf.build.cartFull', { max: 200 });

  it('50 products already in the cart: a step adds 150, the other 50 stay and go first in the next step', async () => {
    report = (items) => capRefused(items, 150);
    const user = await renderWithPreview({
      permissions: ['orders:write', 'carts:read'],
      present: ['orders', 'quick_order', 'carts'],
    });
    await user.click(screen.getByRole('button', { name: stepName() }));
    expect(await screen.findByText(tr(language, 'onBehalf.step.remaining', { count: 300 }))).toBeTruthy();
    expect(screen.getAllByText(cartFull())).toHaveLength(1);
    expect(screen.queryByText(tr(language, 'onBehalf.build.rejectedTitle'))).toBeNull();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    const link = screen.getByRole('link', { name: tr(language, 'onBehalf.build.openCart') });
    expect(link.getAttribute('href')).toBe('/carts/cart-1');
    expect(screen.getByText('SKU-150')).toBeTruthy();

    report = () => [];
    await user.click(screen.getByRole('button', { name: stepName() }));
    await waitFor(() => expect(builds).toHaveLength(2));
    expect(builds[1]!.map((item) => item.productId)).toEqual(Array.from({ length: 200 }, (_, index) => P(150 + index)));
  });

  it('the cart is full and nothing was added: said once, nothing listed, and the step stays; no link without carts:read', async () => {
    report = (items) => [
      { index: 0, productId: items[0]!.productId, variantId: null, quantity: 1, reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' },
      ...capRefused(items, 1),
    ];
    const user = await renderWithPreview();
    await user.click(screen.getByRole('button', { name: stepName() }));
    expect(await screen.findByText(cartFull())).toBeTruthy();
    expect(screen.getAllByText(cartFull())).toHaveLength(1);
    // The quote-only line is still listed, and left out of the next step.
    const title = screen.getByText(tr(language, 'onBehalf.build.rejectedTitle'));
    expect(within((title.closest('div') as HTMLElement).parentElement as HTMLElement).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByRole('link', { name: tr(language, 'onBehalf.build.openCart') })).toBeNull();
    expect(screen.getByText(tr(language, 'onBehalf.step.remaining', { count: 450 }))).toBeTruthy();
    expect((screen.getByRole('button', { name: stepName() }) as HTMLButtonElement).disabled).toBe(false);
  });

  /**
   * Coordinator review on PR #3537 — more than 200 lines left, every one of them left out by an
   * earlier step: no step is left to offer, so the notice says what to do instead of "add them
   * 200 at a time".
   */
  it('every line left out by an earlier step: the notice says to correct the file and import it again', async () => {
    report = (items) =>
      items.map((item, index) => ({ index, productId: item.productId, variantId: null, quantity: 1, reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' }));
    const user = await renderWithPreview();
    await user.click(screen.getByRole('button', { name: stepName() }));
    await waitFor(() => expect(builds).toHaveLength(1));
    await user.click(await screen.findByRole('button', { name: stepName() }));
    await waitFor(() => expect(builds).toHaveLength(2));
    await user.click(await screen.findByRole('button', { name: tr(language, 'onBehalf.action.buildCartStep', { count: 50 }) }));
    await waitFor(() => expect(builds).toHaveLength(3));

    // As the storefront does in this state: *Build cart*, disabled, not "Add the next 0".
    const button = (await screen.findByRole('button', { name: tr(language, 'onBehalf.action.buildCart') })) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const ids = (button.getAttribute('aria-describedby') ?? '').split(' ');
    const notice = ids.map((id) => document.getElementById(id)).find((node) => node !== null);
    expect(notice?.textContent).toBe(tr(language, 'onBehalf.buildLimit.noStep', { count: 450, max: 200 }));
    expect(screen.queryByText(tr(language, 'onBehalf.buildLimit.notice', { count: 450, max: 200 }))).toBeNull();
  });

  /**
   * Coordinator review on PR #3537 — the step's report names the lines this step's build gave a
   * verdict, and no others: not the import's own rejected rows, and not a line an earlier step
   * left out.
   */
  it('the report lists only the lines this step gave a verdict, never the import’s rejected rows', async () => {
    const withUnknown = {
      ...IMPORT,
      rejected: Array.from({ length: 3 }, (_, index) => ({ line: 1000 + index, raw: `NOPE-${index},1`, reason: 'product_not_found' })),
      summary: { ...IMPORT.summary, rejectedCount: 3 },
    };
    const base = postSpy.getMockImplementation()!;
    postSpy.mockImplementation((path: string, body: unknown) =>
      path === '/api/v1/admin/quick-order/import' ? Promise.resolve({ data: withUnknown }) : base(path, body),
    );
    report = (items) => [
      { index: 3, productId: items[3]!.productId, variantId: null, quantity: 1, reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' },
    ];
    const user = await renderWithPreview();
    await user.click(screen.getByRole('button', { name: stepName() }));
    const title = await screen.findByText(tr(language, 'onBehalf.build.rejectedTitle'));
    const listed = within((title.closest('div') as HTMLElement).parentElement as HTMLElement).getAllByRole('listitem');
    expect(listed).toHaveLength(1);
    expect(listed[0]!.textContent).toContain('SKU-3');

    report = (items) => [
      { index: 0, productId: items[0]!.productId, variantId: null, quantity: 1, reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' },
    ];
    await user.click(screen.getByRole('button', { name: stepName() }));
    await waitFor(() => expect(builds).toHaveLength(2));
    const again = within(
      ((await screen.findByText(tr(language, 'onBehalf.build.rejectedTitle'))).closest('div') as HTMLElement).parentElement as HTMLElement,
    );
    await waitFor(() => expect(again.getAllByRole('listitem').map((item) => item.textContent)).toEqual([expect.stringContaining('SKU-200')]));
  });

  /**
   * Coordinator review on PR #3537 — a build whose answer does not come back (the network failed,
   * the request timed out, or the server answered 5xx after it was sent) may have added the lines.
   * The screen says so, with a link to the customer's cart for an operator who may open it, before
   * the operator tries again; a clean refusal reads as it always did.
   */
  describe('a build whose answer does not come back', () => {
    const CARTS = { permissions: ['orders:write', 'carts:read'], present: ['orders', 'quick_order', 'carts'] };
    let fail: (attempt: number) => unknown = () => null;

    beforeEach(() => {
      fail = () => null;
      const base = postSpy.getMockImplementation()!;
      postSpy.mockImplementation((path: string, body: { items: Item[] }) => {
        if (path === '/api/v1/admin/quick-order/build') {
          const failure = fail(builds.length);
          if (failure !== null) {
            builds.push(body.items);
            return Promise.reject(failure);
          }
        }
        return base(path, body);
      });
    });

    const unknown = () => tr(language, 'onBehalf.build.outcomeUnknown');

    it('a network failure on the first step: says the lines may be in the cart, and links to the cart list', async () => {
      fail = () => new TypeError('Failed to fetch');
      const user = await renderWithPreview(CARTS);
      await user.click(screen.getByRole('button', { name: stepName() }));
      expect(await screen.findByText(unknown())).toBeTruthy();
      const link = screen.getByRole('link', { name: tr(language, 'onBehalf.build.openCarts') });
      expect(link.getAttribute('href')).toBe('/carts');
      // The preview is as it was.
      expect(screen.getByText('SKU-0')).toBeTruthy();
    });

    it('a 504 after an earlier step: links to the customer’s cart that step built', async () => {
      fail = (attempt) => (attempt === 1 ? new ApiError(504, { error: { code: 'INTERNAL', message: 'HTTP 504' } }) : null);
      const user = await renderWithPreview(CARTS);
      await user.click(screen.getByRole('button', { name: stepName() }));
      await screen.findByText(tr(language, 'onBehalf.step.remaining', { count: 250 }));
      await user.click(screen.getByRole('button', { name: stepName() }));
      expect(await screen.findByText(unknown())).toBeTruthy();
      const link = screen.getByRole('link', { name: tr(language, 'onBehalf.build.openCart') });
      expect(link.getAttribute('href')).toBe('/carts/cart-1');
    });

    it('the last build (200 lines or fewer) says the same', async () => {
      fail = (attempt) => (attempt === 2 ? new TypeError('Failed to fetch') : null);
      const user = await renderWithPreview(CARTS);
      await user.click(screen.getByRole('button', { name: stepName() }));
      await screen.findByText(tr(language, 'onBehalf.step.remaining', { count: 250 }));
      await user.click(screen.getByRole('button', { name: stepName() }));
      await user.click(await screen.findByRole('button', { name: tr(language, 'onBehalf.action.buildCart') }));
      expect(await screen.findByText(unknown())).toBeTruthy();
    });

    it('no link without carts:read', async () => {
      fail = () => new TypeError('Failed to fetch');
      const user = await renderWithPreview();
      await user.click(screen.getByRole('button', { name: stepName() }));
      expect(await screen.findByText(unknown())).toBeTruthy();
      expect(screen.queryByRole('link')).toBeNull();
    });

    it('a clean refusal is not an unknown outcome', async () => {
      fail = () => new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Refused.' } });
      const user = await renderWithPreview(CARTS);
      await user.click(screen.getByRole('button', { name: stepName() }));
      expect(await screen.findByText('VALIDATION_FAILED: Refused.')).toBeTruthy();
      expect(screen.queryByText(unknown())).toBeNull();
    });

    it('a module that is off is not an unknown outcome either', async () => {
      fail = () => new ApiError(503, { error: { code: 'MODULE_DISABLED', message: 'Off.' } });
      const user = await renderWithPreview(CARTS);
      await user.click(screen.getByRole('button', { name: stepName() }));
      expect(await screen.findByText('MODULE_DISABLED: Off.')).toBeTruthy();
      expect(screen.queryByText(unknown())).toBeNull();
    });
  });
});
