// @vitest-environment jsdom
import axe from 'axe-core';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actionsOf, form, redirectOf } from '../url-errors/actions';

/**
 * Issue #943 (follow-up of PR #942) — a preview with more lines than one build takes
 * (`QUICK_ORDER_BUILD_MAX_ITEMS`, 200) is added to the cart in steps. Past 200 recognised lines the
 * review step offers *Add the next 200 to cart*, which builds the first 200 lines in preview order
 * and keeps the rest in the preview (feature 194's rewrite after a partial build), with a status
 * that says what was added and how many lines remain; once 200 or fewer remain, *Add all to cart*
 * is back. *Send as quote request* stays disabled past 200 with its notice. The page never sends
 * more than 200 items: the backend's `422 too_many_items` stays the guard.
 */

let locale = 'en-US';
let permissions = ['carts.create', 'quote_requests.create'];
const builds: Array<[string, string, Array<{ productId: string; variantId: string | null; quantity: number }>]> = [];
let report: (items: Array<{ productId: string }>) => unknown[] = () => [];
let stored: unknown = null;
/** What the next build throws once it was sent, when anything. */
let buildFailure: unknown = null;

/** The cart the page reads after an add: one that lost its approval to it, when `true` (issue #3633). */
let approvalWithdrawn = false;
/** The store the cart was read for. */
let readFor: unknown = null;
vi.mock('../../lib/api/cart', async (actual) => ({
  ...(await actual<typeof import('../../lib/api/cart')>()),
  getCart: async (_jar: unknown, ctx: unknown) => ({
    cart: ((readFor = ctx), approvalWithdrawn)
      ? { primaryCta: 'submit_for_approval', approvalReturn: { cause: 'cart_changed', returnedAt: '2026-12-28T09:00:00.000Z' } }
      : { primaryCta: 'submit_for_approval', approvalReturn: null },
  }),
}));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({
    customerAccount: {
      organizationRole: { id: 'role-admin', kind: 'administrator', name: 'Administrator' },
      permissions,
    },
    organization: null,
    impersonation: null,
  }),
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'session-cookie' }));
vi.mock('../../lib/server-context', () => ({ getServerContext: async () => ({ locale, ctx: { locale } }) }));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('../../lib/api/rfq', () => ({ getRfqById: async () => ({ businessId: 'RFQ-1' }) }));
vi.mock('../../lib/api/quick-order', () => ({
  searchProducts: async () => [],
  buildQuickOrder: async (session: string, target: string, items: Array<{ productId: string; variantId: string | null; quantity: number }>) => {
    builds.push([session, target, items]);
    if (buildFailure !== null) throw buildFailure;
    if (items.length > 200) throw new Error('the page sent more than a build takes');
    const rejected = report(items);
    return { target, cartId: 'c1', addedCount: items.length - rejected.length, rejected };
  },
  importQuickOrderCsv: async () => ({}),
  importQuickOrderFile: async () => ({}),
}));
vi.mock('../../lib/api/quick-order-preview', () => ({
  readQuickOrderPreview: async () => structuredClone(stored),
  writeQuickOrderPreview: async (_session: string, preview: unknown) => {
    stored = structuredClone(preview);
    return true;
  },
  clearQuickOrderPreview: async () => {
    stored = null;
  },
}));

const { default: QuickOrderPage } = await import('../../app/(account)/quick-order/page');

const productId = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

function previewOf(recognized: number, rejected = 0) {
  return {
    recognized: Array.from({ length: recognized }, (_, index) => ({
      line: index + 2,
      sku: `SKU-${index}`,
      productId: productId(index),
      variantId: null,
      quantity: 1,
    })),
    rejected: Array.from({ length: rejected }, (_, index) => ({
      line: recognized + index + 2,
      raw: `NOPE-${index},1`,
      reason: 'product_not_found',
    })),
    summary: { recognizedCount: recognized, rejectedCount: rejected, mergedCount: 0, truncated: false },
  };
}

type Params = Record<string, string>;

async function tree(params: Params = {}): Promise<ReactElement<{ children: ReactNode[] }>> {
  return (await QuickOrderPage({ searchParams: Promise.resolve(params) })) as ReactElement<{ children: ReactNode[] }>;
}

function panelOf(page: ReactElement<{ children: ReactNode[] }>): ReactElement | undefined {
  return page.props.children.find(
    (child): child is ReactElement => isValidElement(child) && (child.type as { name?: string }).name === 'PreviewPanel',
  );
}

async function html(params: Params = {}): Promise<string> {
  return renderToString(<>{await tree(params)}</>).replaceAll('<!-- -->', '');
}

/** The page's actions, the preview panel's included (a component `actionsOf` does not render). */
async function actions(): Promise<Map<string, (...args: never[]) => unknown>> {
  const page = await tree();
  const found = actionsOf(page);
  const panel = panelOf(page);
  if (panel) for (const [name, run] of actionsOf((panel.type as (props: unknown) => unknown)(panel.props))) found.set(name, run);
  return found;
}

function dom(markup: string): HTMLElement {
  const host = document.createElement('main');
  host.innerHTML = markup;
  document.body.replaceChildren(host);
  return host;
}

function buttonsNamed(host: HTMLElement, name: string): HTMLButtonElement[] {
  return [...host.querySelectorAll('button')].filter((button) => button.textContent === name);
}

/** Runs the step the page offers, and returns where it redirected. */
async function step(): Promise<string> {
  const run = (await actions()).get('addNextStepAction');
  expect(run, 'the step action').toBeDefined();
  return redirectOf(() => run!(form({}) as never));
}

const STEP_EN = 'Add the next 200 to cart';
const STEP_PL = 'Dodaj kolejne pozycje do koszyka (200)';
const NOTICE_EN = 'This list has 450 lines that can be added. Add them to the cart 200 at a time.';
const NOTICE_PL = 'Ta lista zawiera pozycje do dodania: 450. Dodawaj je do koszyka partiami po 200.';
/** Issue #943 — past 1,000 lines the quote request waits too, and the notice says why. */
const NOTICE_OVER_QUOTE_EN =
  'This list has 1200 lines that can be added. Add them to the cart 200 at a time. A quote request takes up to 1000 lines: remove lines, or split the file, to send one.';
const NOTICE_OVER_QUOTE_PL =
  'Ta lista zawiera pozycje do dodania: 1200. Dodawaj je do koszyka partiami po 200. Zapytanie ofertowe może zawierać najwyżej 1000 pozycji: usuń część pozycji albo podziel plik, aby je wysłać.';

beforeEach(() => {
  locale = 'en-US';
  permissions = ['carts.create', 'quote_requests.create'];
  builds.length = 0;
  report = () => [];
  stored = null;
  buildFailure = null;
  approvalWithdrawn = false;
});

describe('quick order — lines added to an approved cart (issue #3633)', () => {
  it.each([
    ['en-US', 'Your cart was changed after it was approved, so the approval was withdrawn.', 'Go to cart'],
    ['pl-PL', 'Twój koszyk zmienił się po akceptacji, więc akceptacja została wycofana.', 'Przejdź do koszyka'],
  ])('says in %s that the approval was withdrawn, with the way to the cart', async (l, sentence, link) => {
    locale = l;
    approvalWithdrawn = true;
    for (const built of ['cart', 'cart_step']) {
      const page = await html({ built, sent: '3', rejected: '1' });
      expect(page).toContain(sentence);
      expect(page).toContain(link);
    }
    // A build that added every line carries no counts; the checkout would refuse this cart, so it is not offered.
    const full = dom(await html({ built: 'cart' }));
    expect(full.textContent).toContain(sentence);
    expect(full.querySelector('a[href$="/cart"]')).not.toBeNull();
    expect(full.querySelector('a[href$="/checkout"]')).toBeNull();
    expect(readFor).toEqual({ locale: l });
    expect(await html({ built: 'quote', sent: '3', rejected: '1' })).not.toContain(sentence);
    // Nothing reached the cart, or nothing was sent: the page does not read it.
    expect(await html({ built: 'cart', sent: '3', rejected: '3' })).not.toContain(sentence);
    expect(await html()).not.toContain(sentence);
  });

  it('says nothing of it for a cart that was not approved', async () => {
    const page = dom(await html({ built: 'cart' }));
    expect(page.textContent).not.toContain('approval was withdrawn');
    expect(page.querySelector('a[href$="/checkout"]')).not.toBeNull();
  });
});

describe('quick order — a large preview is added to the cart in steps (issue #943)', () => {
  it('past 200 lines: the step is offered, Add all is not, and the whole list may go as one quote request', async () => {
    stored = previewOf(450, 3);
    const host = dom(await html());
    const notice = [...host.querySelectorAll('[id]')].find((node) => node.textContent === NOTICE_EN);
    expect(notice, 'the notice').toBeDefined();

    expect(buttonsNamed(host, 'Add all to cart')).toEqual([]);
    const steps = buttonsNamed(host, STEP_EN);
    expect(steps.length).toBeGreaterThanOrEqual(1);
    for (const button of steps) {
      expect(button.disabled).toBe(false);
      expect(button.getAttribute('aria-describedby')?.split(' ')).toContain(notice!.id);
    }
    // The mobile bar offers the same step.
    expect(host.querySelector('.m-actionbar button')?.textContent).toBe(STEP_EN);

    // Issue #943 — a quote request takes up to 1,000 lines, so it is not held back here.
    const [quote] = buttonsNamed(host, 'Send as quote request');
    expect(quote!.disabled).toBe(false);
    expect(quote!.hasAttribute('aria-describedby')).toBe(false);
  });

  it('past 1,000 lines: the step is still offered, and the quote request waits with its notice', async () => {
    stored = previewOf(1200);
    const host = dom(await html());
    const notice = [...host.querySelectorAll('[id]')].find((node) => node.textContent === NOTICE_OVER_QUOTE_EN);
    expect(notice, 'the notice').toBeDefined();
    expect(buttonsNamed(host, STEP_EN).length).toBeGreaterThanOrEqual(1);
    const [quote] = buttonsNamed(host, 'Send as quote request');
    expect(quote!.disabled).toBe(true);
    expect(quote!.getAttribute('aria-describedby')?.split(' ')).toContain(notice!.id);

    locale = 'pl-PL';
    expect(await html()).toContain(NOTICE_OVER_QUOTE_PL);
  });

  it('a step sends the first 200 lines in preview order and keeps the rest, the import’s rejected rows included', async () => {
    stored = previewOf(450, 3);
    expect(await step()).toBe('/quick-order?built=cart_step&sent=200&rejected=0');
    expect(builds).toHaveLength(1);
    const [, target, items] = builds[0]!;
    expect(target).toBe('cart');
    expect(items.map((item) => item.productId)).toEqual(Array.from({ length: 200 }, (_, index) => productId(index)));

    const kept = stored as ReturnType<typeof previewOf>;
    expect(kept.recognized.map((line) => line.sku)).toEqual(Array.from({ length: 250 }, (_, index) => `SKU-${index + 200}`));
    expect(kept.rejected).toHaveLength(3);
  });

  it('after a step: a status says what was added and how many lines remain, and the focus moves to it', async () => {
    stored = previewOf(450, 3);
    const to = await step();
    const host = dom(await html(Object.fromEntries(new URL(to, 'http://shop.test').searchParams)));
    const status = host.querySelector('[role="status"][tabindex="-1"]') as HTMLElement | null;
    expect(status, 'the status').not.toBeNull();
    expect(status!.textContent).toContain('Cart built from your import: 200 of 200 lines added.');
    expect(status!.textContent).toContain('Lines still in the list: 250.');
    expect(host.querySelector(`[data-focus-target="${status!.id}"]`), 'focus moves to the status').not.toBeNull();
    // The step is offered again for the rest.
    expect(buttonsNamed(host, STEP_EN).length).toBeGreaterThanOrEqual(1);
  });

  it('repeats until 200 or fewer remain, then Add all to cart builds the rest and the list is gone', async () => {
    stored = previewOf(450);
    await step();
    await step();
    const host = dom(await html());
    expect(buttonsNamed(host, STEP_EN)).toEqual([]);
    expect(buttonsNamed(host, 'Add all to cart')).toHaveLength(1);
    expect(host.querySelector('button[disabled]')).toBeNull();

    const confirm = (await actions()).get('confirmAction')!;
    expect(await redirectOf(() => confirm(form({ target: 'cart' }) as never))).toBe('/quick-order?built=cart');
    expect(builds.map(([, , items]) => items.length)).toEqual([200, 200, 50]);
    const sent = builds.flatMap(([, , items]) => items.map((item) => item.productId));
    expect(new Set(sent).size).toBe(450);
    expect(stored).toBeNull();
  });

  it('a line the step did not add stays with its verdict, is listed, and is not sent by the next step', async () => {
    stored = previewOf(450);
    report = (items) => [
      { index: 3, productId: items[3]!.productId, variantId: null, quantity: 1, reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' },
    ];
    const to = await step();
    expect(to).toBe('/quick-order?built=cart_step&sent=200&rejected=1');
    const host = dom(await html(Object.fromEntries(new URL(to, 'http://shop.test').searchParams)));
    const status = host.querySelector('[role="status"][tabindex="-1"]') as HTMLElement;
    expect(status.textContent).toContain('Cart built from your import: 199 of 200 lines added.');
    expect(status.textContent).toContain('Lines still in the list: 251.');
    expect(status.querySelectorAll('li')).toHaveLength(1);
    expect(status.querySelector('li')!.textContent).toContain('SKU-3');

    report = () => [];
    await step();
    const second = builds[1]![2].map((item) => item.productId);
    expect(second).not.toContain(productId(3));
    expect(second[0]).toBe(productId(200));
  });

  it('reads in Polish', async () => {
    locale = 'pl-PL';
    stored = previewOf(450);
    const markup = await html();
    expect(markup).toContain(NOTICE_PL);
    expect(buttonsNamed(dom(markup), STEP_PL).length).toBeGreaterThanOrEqual(1);
    const to = await step();
    const after = await html(Object.fromEntries(new URL(to, 'http://shop.test').searchParams));
    expect(after).toContain('Koszyk utworzony z importu: dodano 200 z 200 pozycji.');
    expect(after).toContain('Pozycje pozostałe na liście: 250.');
  });

  it('a member who may only request quotes is not offered the step, and sends the list as one quote request', async () => {
    permissions = ['quote_requests.create'];
    stored = previewOf(450);
    const markup = await html();
    expect(markup).not.toContain(STEP_EN);
    expect(markup).not.toContain('lines that can be added');
    const [quote] = buttonsNamed(dom(markup), 'Send as quote request');
    expect(quote!.disabled).toBe(false);
  });

  it('a step posted for a list of 200 or fewer lines builds it whole', async () => {
    stored = previewOf(120);
    const run = (await (async () => {
      stored = previewOf(450);
      const found = await actions();
      stored = previewOf(120);
      return found;
    })()).get('addNextStepAction')!;
    expect(await redirectOf(() => run(form({}) as never))).toBe('/quick-order?built=cart');
    expect(builds.map(([, , items]) => items.length)).toEqual([120]);
  });

  it('a step for a preview that has expired asks for the list again', async () => {
    stored = previewOf(450);
    const run = (await actions()).get('addNextStepAction')!;
    stored = null;
    expect(await redirectOf(() => run(form({}) as never))).toBe('/quick-order?problem=preview_expired');
    expect(builds).toEqual([]);
  });

  it.each(['en-US', 'pl-PL'])('the review step has no WCAG 2.2 AA violation axe can find (%s)', async (language) => {
    locale = language;
    stored = previewOf(450, 2);
    const panel = panelOf(await tree())!;
    const result = await axe.run(dom(renderToString(panel)), {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([]);
  }, 120_000);
});

/**
 * Coordinator ruling (b) on issue #943 — the cart holds at most 200 different products. A line the
 * full cart refuses (`CART_LINE_CAP_EXCEEDED`) gets no verdict and is not listed: it stays in the
 * list for the next step, and the status says once that the cart is full, with a link to the cart,
 * and how long the list is kept. A line of a product already in the cart still goes in.
 */
describe('quick order — a step into a cart that is full or fills up (issue #943, ruling (b))', () => {
  const CART_FULL_EN = 'Your cart holds at most 200 different products. Place the order or request a quote, then add the next ones.';
  const CART_FULL_PL =
    'Koszyk mieści najwyżej 200 różnych produktów. Złóż zamówienie lub wyślij zapytanie ofertowe, a potem dodaj kolejne pozycje.';
  const KEPT_EN = 'The list is kept here for 60 minutes after its last change.';
  const KEPT_PL = 'Lista jest tu przechowywana przez 60 minut od ostatniej zmiany.';

  const capRefused = (items: Array<{ productId: string }>, from: number) =>
    items.slice(from).map((item, offset) => ({
      index: from + offset,
      productId: item.productId,
      variantId: null,
      quantity: 1,
      reason: 'refused',
      code: 'CART_LINE_CAP_EXCEEDED',
    }));

  async function statusAfter(to: string): Promise<{ host: HTMLElement; status: HTMLElement }> {
    const host = dom(await html(Object.fromEntries(new URL(to, 'http://shop.test').searchParams)));
    const status = host.querySelector('[role="status"][tabindex="-1"]') as HTMLElement | null;
    expect(status, 'the status').not.toBeNull();
    return { host, status: status! };
  }

  const count = (text: string, part: string) => text.split(part).length - 1;

  it('50 products already in the cart: a step adds 150, the other 50 stay in the list and go first in the next step', async () => {
    stored = previewOf(450);
    report = (items) => capRefused(items, 150);
    const to = await step();
    expect(to).toBe('/quick-order?built=cart_step&sent=200&rejected=0&full=50');

    const { host, status } = await statusAfter(to);
    expect(status.textContent).toContain('Cart built from your import: 150 of 200 lines added.');
    expect(count(status.textContent ?? '', CART_FULL_EN)).toBe(1);
    expect(status.textContent).toContain('Lines still in the list: 300.');
    expect(status.textContent).toContain(KEPT_EN);
    // The cap-refused lines are not listed: they are not a verdict.
    expect(status.querySelectorAll('li')).toHaveLength(0);
    expect(status.querySelector('a[href$="/cart"]'), 'a link to the cart').not.toBeNull();
    // They stay in the list as ordinary lines, and the step is still offered.
    expect(host.textContent).toContain('SKU-150');
    expect(buttonsNamed(host, STEP_EN).length).toBeGreaterThanOrEqual(1);

    report = () => [];
    await step();
    expect(builds[1]![2].map((item) => item.productId)).toEqual(Array.from({ length: 200 }, (_, index) => productId(150 + index)));
  });

  it('the cart is full and nothing was added: says so once, lists no line, links to the cart, and the step stays', async () => {
    stored = previewOf(450);
    report = (items) => capRefused(items, 0);
    const to = await step();
    expect(to).toBe('/quick-order?built=cart_step&sent=200&rejected=0&full=200');

    const { host, status } = await statusAfter(to);
    expect(status.textContent).toContain('No lines were added to your cart.');
    expect(count(host.textContent ?? '', CART_FULL_EN)).toBe(1);
    expect(status.textContent).toContain('Lines still in the list: 450.');
    expect(status.querySelectorAll('li')).toHaveLength(0);
    expect(status.querySelector('a[href$="/cart"]'), 'a link to the cart').not.toBeNull();
    expect(buttonsNamed(host, STEP_EN).length).toBeGreaterThanOrEqual(1);
    expect((stored as ReturnType<typeof previewOf>).recognized).toHaveLength(450);
  });

  it('another refusal in the same step is still listed with its reason, the full cart once beside it', async () => {
    stored = previewOf(450);
    report = (items) => [
      { index: 3, productId: items[3]!.productId, variantId: null, quantity: 1, reason: 'refused', code: 'CART_PRODUCT_QUOTE_ONLY' },
      ...capRefused(items, 190),
    ];
    const to = await step();
    expect(to).toBe('/quick-order?built=cart_step&sent=200&rejected=1&full=10');
    const { status } = await statusAfter(to);
    expect(status.textContent).toContain('Cart built from your import: 189 of 200 lines added.');
    expect(status.querySelectorAll('li')).toHaveLength(1);
    expect(status.querySelector('li')!.textContent).toContain('SKU-3');
    expect(count(status.textContent ?? '', CART_FULL_EN)).toBe(1);
  });

  it('the last build (200 lines or fewer) into a full cart keeps the lines, says so once, and Add all stays', async () => {
    stored = previewOf(120);
    report = (items) => capRefused(items, 100);
    const confirm = (await actions()).get('confirmAction')!;
    const to = await redirectOf(() => confirm(form({ target: 'cart' }) as never));
    expect(to).toBe('/quick-order?built=cart&sent=120&rejected=0&full=20');
    const host = dom(await html(Object.fromEntries(new URL(to, 'http://shop.test').searchParams)));
    expect(count(host.textContent ?? '', CART_FULL_EN)).toBe(1);
    expect(host.textContent).toContain('Cart built from your import: 100 of 120 lines added.');
    expect(host.textContent).toContain(KEPT_EN);
    expect(host.querySelector('[role="status"] li')).toBeNull();
    expect(host.querySelector('[role="status"] a[href$="/cart"]')).not.toBeNull();
    expect((stored as ReturnType<typeof previewOf>).recognized.map((line) => line.sku)).toEqual(
      Array.from({ length: 20 }, (_, index) => `SKU-${100 + index}`),
    );
    expect(buttonsNamed(host, 'Add all to cart')).toHaveLength(1);
  });

  it('reads in Polish', async () => {
    locale = 'pl-PL';
    stored = previewOf(450);
    report = (items) => capRefused(items, 150);
    const { status } = await statusAfter(await step());
    expect(status.textContent).toContain('Koszyk utworzony z importu: dodano 150 z 200 pozycji.');
    expect(count(status.textContent ?? '', CART_FULL_PL)).toBe(1);
    expect(status.textContent).toContain(KEPT_PL);
  });
});

/**
 * Coordinator review on PR #3537 — the step's report names the lines THIS step gave a verdict, and
 * no others: not the import's own rejected rows (an unknown SKU from the file reads like a line the
 * build did not find), and not a line an earlier step left out. Its list is bounded as the last
 * build's report is: at most the count the URL carries, with "+N more" for the lines it cannot name.
 */
describe('quick order — the step report names only the lines this step gave a verdict', () => {
  const quoteOnly = (index: number, items: Array<{ productId: string }>) => ({
    index,
    productId: items[index]!.productId,
    variantId: null,
    quantity: 1,
    reason: 'refused',
    code: 'CART_PRODUCT_QUOTE_ONLY',
  });
  const notFound = (index: number, items: Array<{ productId: string }>) => ({
    index,
    productId: items[index]!.productId,
    variantId: null,
    quantity: 1,
    reason: 'product_not_found',
  });

  async function statusOf(to: string): Promise<HTMLElement> {
    const host = dom(await html(Object.fromEntries(new URL(to, 'http://shop.test').searchParams)));
    const status = host.querySelector('[role="status"][tabindex="-1"]') as HTMLElement | null;
    expect(status, 'the status').not.toBeNull();
    return status!;
  }

  it('3 000 unknown SKUs from the import: the report lists the step’s two lines, and none of them', async () => {
    stored = previewOf(450, 3000);
    report = (items) => [quoteOnly(3, items), notFound(5, items)];
    const to = await step();
    expect(to).toBe('/quick-order?built=cart_step&sent=200&rejected=2');
    const status = await statusOf(to);
    const listed = [...status.querySelectorAll('li')].map((item) => item.textContent ?? '');
    expect(listed).toHaveLength(2);
    expect(listed[0]).toContain('SKU-3');
    expect(listed[1]).toContain('SKU-5');
    expect(status.textContent).not.toContain('NOPE-');
    // The import's rows are still in the list's rejected table, where they were.
    expect((stored as ReturnType<typeof previewOf>).rejected).toHaveLength(3001);
  });

  it('a line an earlier step left out is not listed again by the next step', async () => {
    stored = previewOf(450);
    report = (items) => [quoteOnly(3, items)];
    await step();
    report = (items) => [quoteOnly(0, items)];
    const to = await step();
    const listed = [...(await statusOf(to)).querySelectorAll('li')].map((item) => item.textContent ?? '');
    expect(listed).toHaveLength(1);
    expect(listed[0]).toContain('SKU-200');
  });

  it('every line added: no line is listed, the import’s unknown SKUs included', async () => {
    stored = previewOf(450, 3);
    const status = await statusOf(await step());
    expect(status.querySelectorAll('li')).toHaveLength(0);
    expect(status.textContent).not.toContain('NOPE-');
  });

  it('lines it cannot name are counted: "+N more" when the rest of the list was not kept', async () => {
    stored = previewOf(450, 3);
    report = (items) => [quoteOnly(3, items), notFound(5, items)];
    const to = await step();
    stored = null;
    const status = await statusOf(to);
    expect(status.querySelectorAll('li')).toHaveLength(1);
    expect(status.querySelector('li')!.textContent).toBe('+2 more');
  });

  it('never lists more lines than the step reported', async () => {
    stored = previewOf(450);
    report = (items) => [quoteOnly(3, items), quoteOnly(4, items)];
    const to = await step();
    const params = new URL(to, 'http://shop.test').searchParams;
    params.set('rejected', '1');
    const status = await statusOf(`/quick-order?${params.toString()}`);
    expect(status.querySelectorAll('li')).toHaveLength(1);
  });

  it('an edit to the list forgets which lines the last step left out', async () => {
    stored = previewOf(450);
    report = (items) => [quoteOnly(3, items)];
    await step();
    expect((stored as { stepVerdictLines?: number[] }).stepVerdictLines).toEqual([5]);
    const update = (await actions()).get('updateQuantityAction')!;
    await redirectOf(() => update(form({ line: '205', quantity: '2' }) as never));
    expect((stored as { stepVerdictLines?: number[] }).stepVerdictLines).toBeUndefined();
  });
});

/**
 * Coordinator review on PR #3537 — a build whose answer does not come back (the network failed, the
 * request timed out, or the backend answered 5xx after it was sent) may have added the lines: a
 * retry would add them again. The page says they may already be in the cart, with a link to it,
 * before the buyer tries again; the list stays as it was. A clean refusal reads as it always did.
 */
describe('quick order — a build whose answer does not come back', () => {
  const UNKNOWN_EN = 'No answer came back about these lines. They may already be in your cart: check it before you add them again.';
  const UNKNOWN_PL = 'Nie dotarła odpowiedź w sprawie tych pozycji. Mogą już być w koszyku: sprawdź go, zanim dodasz je ponownie.';
  const apiError = (status: number, code: string) => Object.assign(new Error(`${code}: refused`), { status, code, detail: 'refused' });

  async function pageAfter(to: string): Promise<HTMLElement> {
    return dom(await html(Object.fromEntries(new URL(to, 'http://shop.test').searchParams)));
  }

  it.each([
    ['a network failure', new TypeError('fetch failed')],
    ['a timeout', Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })],
    ['a 504 from the gateway', apiError(504, 'INTERNAL')],
    ['a 500', apiError(500, 'INTERNAL')],
  ])('%s during a step: the lines may be in the cart, with a link to it, and the list stays', async (_name, failure) => {
    stored = previewOf(450, 3);
    const before = structuredClone(stored);
    buildFailure = failure;
    const to = await step();
    expect(to).toBe('/quick-order?problem=build_unknown');
    expect(stored).toEqual(before);
    const host = await pageAfter(to);
    const notice = [...host.querySelectorAll('p')].find((node) => node.textContent?.startsWith(UNKNOWN_EN));
    expect(notice, 'the notice').toBeDefined();
    expect(notice!.querySelector('a[href$="/cart"]')?.textContent).toBe('Open cart');
  });

  it('the last build to the cart says the same', async () => {
    stored = previewOf(120);
    buildFailure = new TypeError('fetch failed');
    const confirm = (await actions()).get('confirmAction')!;
    expect(await redirectOf(() => confirm(form({ target: 'cart' }) as never))).toBe('/quick-order?problem=build_unknown');
  });

  it('a quote request is not a cart: its failure reads as before', async () => {
    stored = previewOf(120);
    buildFailure = new TypeError('fetch failed');
    const confirm = (await actions()).get('confirmAction')!;
    expect(await redirectOf(() => confirm(form({ target: 'quote_request' }) as never))).toBe('/quick-order?problem=build_failed');
  });

  it.each([
    ['a validation refusal', apiError(422, 'VALIDATION_FAILED'), 'build_failed'],
    ['a module that is off', apiError(503, 'MODULE_DISABLED'), 'build_failed'],
  ])('%s is a clean refusal, not an unknown outcome', async (_name, failure, code) => {
    stored = previewOf(450);
    buildFailure = failure;
    const to = await step();
    expect(to).not.toContain('build_unknown');
    expect(to.startsWith(`/quick-order?problem=${code}`)).toBe(true);
  });

  it('reads in Polish', async () => {
    locale = 'pl-PL';
    stored = previewOf(450);
    buildFailure = new TypeError('fetch failed');
    const host = await pageAfter(await step());
    const notice = [...host.querySelectorAll('p')].find((node) => node.textContent?.startsWith(UNKNOWN_PL));
    expect(notice, 'the notice').toBeDefined();
    expect(notice!.querySelector('a[href$="/cart"]')).not.toBeNull();
  });
});
