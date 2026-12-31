import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { OrgCartDetail } from '../../lib/api/cart';

/**
 * Issue #650 — the Organization administrator's cart detail
 * (`/organization/carts/[id]`): owner, lines, total and submission time, and
 * for a pending cart the two answers — approve, or reject with a reason.
 *
 * The page is an async server component, awaited and rendered with the
 * session, the account and the cart client mocked (the pattern of
 * `test/checkout/cart-page-locale.test.tsx`). SSR-only: the markup is the
 * assertion.
 */
let locale = 'en-US';
let permissions: string[] = ['carts.approve'];
let roleKind = 'custom';
let isPersonal = false;
let detail: OrgCartDetail | null = null;
let loadError: Error | null = null;

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'session',
  getAnonCartCookie: async () => null,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale, ctx: { locale } }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({
    customerAccount: {
      id: 'approver-1',
      organizationRole: { id: 'role-1', kind: roleKind, name: 'Purchasing' },
      permissions,
    },
    organization: { id: 'org-1', name: 'Acme', isPersonal },
  }),
}));
vi.mock('../../lib/api/cart', () => ({
  getOrganizationCart: async () => {
    if (loadError) throw loadError;
    return detail;
  },
  approveOrganizationCart: async () => undefined,
  rejectOrganizationCart: async () => undefined,
}));

const { default: OrgCartDetailPage } = await import('../../app/(account)/organization/carts/[id]/page');

const CART_ID = '00000000-0000-4000-8000-000000000650';

function pendingCart(overrides: Partial<OrgCartDetail> = {}): OrgCartDetail {
  return {
    id: CART_ID,
    ownerCustomerAccountId: 'member-1',
    ownerDisplayName: 'buyer@acme.example',
    ownerEmail: 'buyer@acme.example',
    orderId: null,
    status: 'active',
    approvalStatus: 'pending',
    itemCount: 1,
    total: { amount: 30, currency: 'PLN' },
    lastActivityAt: '2026-11-03T09:00:00.000Z',
    submittedForApprovalAt: '2026-11-03T09:00:00.000Z',
    approvedAt: null,
    rejectedAt: null,
    rejectedReason: null,
    items: [
      {
        id: 'line-1',
        productId: 'product-1',
        variantId: null,
        displayName: 'Hex bolt M8',
        productSku: 'BOLT-M8',
        quantity: 3,
        unitPrice: { amount: 10, currency: 'PLN' },
        lineTotal: { amount: 30, currency: 'PLN' },
      },
    ],
    ...overrides,
  };
}

async function render(searchParams: Record<string, string> = {}): Promise<string> {
  const tree = await OrgCartDetailPage({
    params: Promise.resolve({ id: CART_ID }),
    searchParams: Promise.resolve(searchParams),
  });
  return renderToString(<>{tree}</>).replaceAll('<!-- -->', '');
}

beforeEach(() => {
  locale = 'en-US';
  permissions = ['carts.approve'];
  roleKind = 'custom';
  isPersonal = false;
  detail = pendingCart();
  loadError = null;
});

describe('organization cart detail — issue #650', () => {
  it('shows the owner, the lines, the total and when it was submitted', async () => {
    const html = await render();
    expect(html).toContain('buyer@acme.example');
    expect(html).toContain('Hex bolt M8');
    expect(html).toContain('BOLT-M8');
    expect(html).toMatch(/<td[^>]*>3<\/td>/);
    expect(html).toContain('Submitted for approval');
    expect(html).toContain('Awaiting approval');
    expect(html).toContain('30');
    expect(html).toContain('href="/organization/carts"');
  });

  it('keeps a long owner e-mail inside the card on a phone (issue #3386)', async () => {
    detail = pendingCart({ ownerDisplayName: 'Ewa Example', ownerEmail: 'procurement.department.north@a-long-company-name.example' });
    const html = await render();
    // The value column may shrink below the address's width, and the address may break to fit it.
    expect(html).toMatch(/<dl class="[^"]*grid-cols-\[max-content_minmax\(0,1fr\)\]/);
    expect(html).toMatch(/<small class="[^"]*\[overflow-wrap:anywhere\][^"]*">procurement\.department\.north@/);
  });

  it('offers approve and a reject form whose reason is required, for a pending cart', async () => {
    const html = await render();
    expect(html).toContain('Approve cart');
    expect(html).toContain('Reject cart');
    expect(html).toMatch(/<textarea[^>]*name="reason"[^>]*required/);
    expect(html).toMatch(/<textarea[^>]*maxLength="2000"/);
    expect(html).toMatch(/<label[^>]*for="reject-reason"/);
    expect(html).toContain(`name="cartId" value="${CART_ID}"`);
  });

  it.each(['approved', 'rejected_by_org_admin', 'not_required'] as const)(
    'offers no decision for a cart that is %s, and says why',
    async (approvalStatus) => {
      detail = pendingCart({
        approvalStatus,
        ...(approvalStatus === 'rejected_by_org_admin'
          ? { status: 'rejected', rejectedAt: '2026-11-03T10:00:00.000Z', rejectedReason: 'Over budget' }
          : {}),
      });
      const html = await render();
      expect(html).not.toContain('Approve cart');
      expect(html).not.toContain('<textarea');
      expect(html).toContain('This cart is not awaiting approval');
    },
  );

  it.each([
    ['en-US', 'The coupon SPRING on this cart stopped applying after the approval'],
    ['pl-PL', 'Kupon SPRING w tym koszyku przestał obowiązywać po akceptacji'],
  ])('tells the approver why an approved cart is back, in %s', async (l, sentence) => {
    locale = l;
    expect(await render()).not.toContain(sentence);
    detail = pendingCart({
      approvalReturn: { cause: 'coupon_dropped', code: 'SPRING', reason: 'expired', returnedAt: '2026-12-28T09:00:00.000Z' },
    });
    expect(await render()).toContain(sentence);
  });

  it.each([
    ['en-US', 'pending', 'prices_updated', 'Prices in this cart changed after the approval.'],
    ['pl-PL', 'pending', 'prices_updated', 'Ceny w tym koszyku zmieniły się po akceptacji.'],
    ['en-US', 'not_required', 'cart_changed', 'The cart changed after it was approved'],
    ['pl-PL', 'not_required', 'cart_changed', 'Koszyk zmienił się po akceptacji'],
  ] as const)('tells them in %s of a cart now %s why (%s)', async (l, approvalStatus, cause, sentence) => {
    locale = l;
    detail = pendingCart({ approvalStatus, approvalReturn: { cause, returnedAt: '2026-12-28T09:00:00.000Z' } });
    expect(await render()).toContain(sentence);
  });

  it('shows the reason a rejected cart was rejected for', async () => {
    detail = pendingCart({
      status: 'rejected',
      approvalStatus: 'rejected_by_org_admin',
      rejectedAt: '2026-11-03T10:00:00.000Z',
      rejectedReason: 'Over the quarterly budget',
    });
    expect(await render()).toContain('Over the quarterly budget');
  });

  it.each([
    ['en-US', 'approved', 'The cart was approved. Its owner can now place the order.'],
    ['pl-PL', 'approved', 'Koszyk został zaakceptowany. Jego właściciel może teraz złożyć zamówienie.'],
    ['en-US', 'rejected', 'The cart was rejected. Its owner will see the reason in their cart.'],
    ['pl-PL', 'rejected', 'Koszyk został odrzucony. Jego właściciel zobaczy powód w swoim koszyku.'],
  ])('confirms the answer in %s (%s)', async (l, done, sentence) => {
    locale = l;
    const html = await render({ done });
    expect(html).toContain(sentence);
    expect(html).toContain('role="status"');
  });

  it.each([
    ['en-US', 'CART_APPROVAL_NOT_PENDING', 'This cart is no longer awaiting approval: it has already been answered.'],
    ['pl-PL', 'CART_APPROVAL_NOT_PENDING', 'Ten koszyk nie oczekuje już na akceptację'],
    ['en-US', 'REASON_REQUIRED', 'Give a reason for the rejection'],
    ['pl-PL', 'REASON_REQUIRED', 'Podaj powód odrzucenia'],
    ['en-US', 'SOMETHING_ELSE', 'The answer could not be saved. Try again.'],
    ['pl-PL', 'SOMETHING_ELSE', 'Nie udało się zapisać decyzji. Spróbuj ponownie.'],
  ])('names the refusal in %s (%s)', async (l, error, sentence) => {
    locale = l;
    const html = await render({ error });
    expect(html).toContain(sentence);
    expect(html).toContain('role="alert"');
  });

  it('links a missing reason to the field it is about', async () => {
    const html = await render({ error: 'REASON_REQUIRED' });
    expect(html).toMatch(/<textarea[^>]*aria-invalid="true"/);
    expect(html).toMatch(/<textarea[^>]*aria-describedby="reject-reason-error"/);
    expect(html).toContain('id="reject-reason-error"');
  });

  it('never renders an error parameter that is not a known code as text', async () => {
    const html = await render({ error: 'Call +48 000 000 000 to unlock' });
    expect(html).not.toContain('+48 000');
    expect(html).toContain('The answer could not be saved. Try again.');
  });

  it('says the cart does not exist, in Polish too, for an unknown id', async () => {
    detail = null;
    expect(await render()).toContain('This cart does not exist or is not in your organization.');
    locale = 'pl-PL';
    expect(await render()).toContain('Ten koszyk nie istnieje albo nie należy do Twojej organizacji.');
  });

  it('says the cart could not be loaded when the read fails', async () => {
    loadError = new Error('boom');
    expect(await render()).toContain('Could not load the cart.');
  });

  it('refuses a member without carts.approve (feature 170, FR-033)', async () => {
    permissions = ['carts.create'];
    const html = await render();
    expect(html).toContain('Only members allowed to approve carts can see this page.');
    expect(html).not.toContain('Approve cart');
  });

  it('sends the member of a personal Organization to the account page (FR-070a)', async () => {
    isPersonal = true;
    await expect(render()).rejects.toThrow('redirect /account');
  });

  it('offers no decision on the approver’s own pending cart, and says who answers it (FR-032)', async () => {
    detail = pendingCart({ ownerCustomerAccountId: 'approver-1' });
    const html = await render();
    expect(html).not.toContain('Approve cart');
    expect(html).not.toContain('<textarea');
    expect(html).toContain('This is your own cart: another member allowed to approve carts answers it.');
  });

  it.each([
    ['en-US', 'CART_APPROVAL_SELF_APPROVE', 'You cannot approve or reject your own cart.'],
    ['pl-PL', 'CART_APPROVAL_SELF_APPROVE', 'Nie możesz zaakceptować ani odrzucić własnego koszyka.'],
    ['en-US', 'ORGANIZATION_PERMISSION_REQUIRED', 'Your role does not allow approving or rejecting carts.'],
    ['pl-PL', 'ORGANIZATION_PERMISSION_REQUIRED', 'Twoja rola nie pozwala akceptować ani odrzucać koszyków.'],
  ])('names the feature-170 refusal in %s (%s)', async (l, error, sentence) => {
    locale = l;
    const html = await render({ error });
    expect(html).toContain(sentence);
    expect(html).toContain('role="alert"');
  });

  it('renders in Polish with no English left in the decision', async () => {
    locale = 'pl-PL';
    const html = await render();
    for (const text of ['Zaakceptuj koszyk', 'Odrzuć koszyk', 'Powód odrzucenia', 'Oczekuje na akceptację']) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain('Approve cart');
  });
});

/** Issue #751 — the owner as on the members page, and amounts that say they are net. */
describe('organization cart detail — issue #751', () => {
  it.each(['en-US', 'pl-PL'])('names the owner by full name, the e-mail beside it (%s)', async (l) => {
    locale = l;
    detail = pendingCart({ ownerDisplayName: 'Jan Kowalski', ownerEmail: 'jan@acme.example' });
    const html = await render();
    expect(html).toMatch(/<h1>[^<]*Jan Kowalski[^<]*<\/h1>/);
    expect(html).toMatch(/<dd[^>]*>Jan Kowalski<small[^>]*>jan@acme\.example<\/small><\/dd>/);
  });

  it.each([
    ['en-US', 'net'],
    ['pl-PL', 'netto'],
  ])('labels the total and the line prices as net (%s)', async (l, net) => {
    locale = l;
    const html = await render();
    // The amount ends in the currency (pl-PL "30,00 zł") or in its digits (en-US "PLN 30.00").
    const labelled = html.match(new RegExp(`(?:zł|\\d)<span[^>]*>${net}</span>`, 'g')) ?? [];
    // The total, the line's unit price and its line total.
    expect(labelled).toHaveLength(3);
  });

  it.each(['en-US', 'pl-PL'])('leaves the total of a completed cart empty, not zero (%s)', async (l) => {
    locale = l;
    detail = pendingCart({
      status: 'completed',
      approvalStatus: 'approved',
      itemCount: 0,
      total: { amount: 0, currency: 'PLN' },
      items: [],
    });
    const html = await render();
    expect(html).not.toContain('0,00');
    expect(html).toMatch(/<dd class="m-0 font-semibold">—<\/dd>/);
  });
});

/** Issue #3634 — the approver decides on the amount the buyer pays. */
describe('organization cart detail — the discount and the amount to pay', () => {
  const AMOUNTS = {
    discount: { code: 'SPRING', amount: 3.69, currency: 'PLN' },
    grandTotal: { amount: 27, currency: 'PLN' },
    vat: {
      currency: 'PLN',
      rows: [{ taxRate: 0.23, net: 30, vat: 6.9, gross: 36.9 }],
      vatTotal: 6.9,
      subtotalGross: 36.9,
      discountNet: 3,
      grandTotalGross: 33.21,
    },
  };
  const text = async (): Promise<string> => (await render()).replace(/<[^>]+>/g, ' ').replace(/[\s\u00a0]+/g, ' ');

  it.each([
    ['en-US', ['Subtotal (1 item)', 'Discount (SPRING)', 'To pay', '33.21 gross', '27.00 net', 'calculated at checkout', 'Without delivery and payment charges']],
    ['pl-PL', ['Suma (1 pozycja)', 'Rabat (SPRING)', 'Do zapłaty', '33,21 zł brutto', '27,00 zł netto', 'naliczana w kasie', 'Bez kosztów dostawy i płatności']],
  ])('shows them under the lines, without delivery (%s)', async (l, parts) => {
    locale = l;
    detail = pendingCart(AMOUNTS);
    const shown = await text();
    for (const part of parts) expect(shown).toContain(part);
    // The net first, as in the buyer's cart (issue #3822); the discount is a deduction in both columns.
    expect(shown.indexOf(parts[4]!)).toBeLessThan(shown.indexOf(parts[3]!));
    expect(shown.match(/−/g)).toHaveLength(2);
  });

  it('names no discount where there is none, and still the amount to pay', async () => {
    detail = pendingCart({ ...AMOUNTS, discount: null });
    const shown = await text();
    expect(shown).not.toContain('Discount');
    expect(shown).toContain('To pay');
  });

  it('keeps the total of the lines where the answer has no amounts', async () => {
    const shown = await text();
    expect(shown).not.toContain('To pay');
    expect(shown).toContain('30.00 net');
  });
});

/**
 * Owner ruling on PR #760 (issue #751): a completed cart links to the order it
 * produced, for a viewer the order page would answer — the Administrator, a
 * role holding `orders.view_organization`, or the order's own buyer.
 */
describe('organization cart detail — a completed cart links to its order (issue #751)', () => {
  const completed = (owner = 'member-1'): OrgCartDetail =>
    pendingCart({
      ownerCustomerAccountId: owner,
      status: 'completed',
      approvalStatus: 'approved',
      itemCount: 0,
      total: { amount: 0, currency: 'PLN' },
      items: [],
      orderId: '00000000-0000-4000-8000-000000000751',
    });
  const link = (label: string, text: string): RegExp =>
    new RegExp(`<dt[^>]*>${label}</dt><dd[^>]*><a[^>]*href="/orders/00000000-0000-4000-8000-000000000751"[^>]*>${text}</a></dd>`);

  it.each([
    ['en-US', 'Order', 'View order'],
    ['pl-PL', 'Zamówienie', 'Zobacz zamówienie'],
  ])('links it for a role holding orders.view_organization (%s)', async (l, label, text) => {
    locale = l;
    permissions = ['carts.approve', 'orders.view_organization'];
    detail = completed();
    expect(await render()).toMatch(link(label, text));
  });

  it('links it for the Administrator, and for the buyer who placed it', async () => {
    roleKind = 'administrator';
    detail = completed();
    expect(await render()).toMatch(link('Order', 'View order'));
    roleKind = 'custom';
    detail = completed('approver-1');
    expect(await render()).toMatch(link('Order', 'View order'));
  });

  it('offers no link to a viewer the order page would not answer', async () => {
    detail = completed();
    expect(await render()).not.toContain('/orders/');
  });
});

describe('organization cart detail — its links look like links (issue #1214)', () => {
  it('gives the back link the shared link style at the 44px floor', async () => {
    expect(await render()).toMatch(
      /<a class="b2b-account__link b2b-account__link--standalone" href="\/organization\/carts">← All organization carts<\/a>/,
    );
  });

  it('gives "View order" the shared link style at the 44px floor', async () => {
    roleKind = 'administrator';
    detail = pendingCart({
      status: 'completed',
      approvalStatus: 'approved',
      itemCount: 0,
      total: { amount: 0, currency: 'PLN' },
      items: [],
      orderId: '00000000-0000-4000-8000-000000000751',
    });
    expect(await render()).toMatch(
      /<a class="b2b-account__link b2b-account__link--standalone" href="\/orders\/00000000-0000-4000-8000-000000000751">View order<\/a>/,
    );
  });
});

describe('organization cart detail — amounts in the page language (issue #3385)', () => {
  it.each([
    ['en-US', 'PLN 149.49', '149,49'],
    ['pl-PL', '149,49 zł', 'PLN 149.49'],
  ])('formats the unit price, the line total and the cart total in %s', async (l, shown, absent) => {
    locale = l;
    const cart = pendingCart();
    const money = { amount: 149.49, currency: 'PLN' };
    detail = { ...cart, total: money, items: cart.items.map((item) => ({ ...item, unitPrice: money, lineTotal: money })) };
    const html = (await render()).replaceAll('\u00a0', ' ');
    expect(html.split(shown).length - 1).toBe(3);
    expect(html).not.toContain(absent);
  });
});
