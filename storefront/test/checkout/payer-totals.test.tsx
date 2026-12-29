// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CheckoutPayer } from '@endora-commerce/contracts';
import { CheckoutPayerScope, PayerBillingSection, PayerSelector, useCheckoutPayer } from '../../components/checkout/CheckoutPayer';
import { CheckoutReview, type CheckoutPreviewAction } from '../../components/checkout/CheckoutReview';

/**
 * `specs/182-related-payers/` RP-16 (b), FR-064 — switching *Paid by* recomputes the totals
 * through the order preview **with the payer**, so the net, VAT and gross shown are what
 * placement writes. Without a payer the initial buyer preview is reused and nothing extra is shown (SC-007).
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PAYER: CheckoutPayer = {
  payerOrganizationId: '00000000-0000-4000-8000-0000000000b2',
  name: 'Payer SA',
  taxId: 'PL1234567890',
  commercialTerms: 'buyer',
  billingAddresses: [
    { id: 'pa1', recipientName: 'Payer SA', street: 'ul. Płatnika 9', city: 'Kraków', postalCode: '30-001', country: 'PL', phone: null },
  ],
  paymentMethodIds: null,
  creditAvailable: null, creditCurrency: null,
};

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function BillingFields() {
  const payer = useCheckoutPayer();
  return payer ? <PayerBillingSection payer={payer} locale="en-US" /> : null;
}

async function render(
  action: CheckoutPreviewAction,
  payerCredits: ComponentProps<typeof CheckoutReview>['payerCredits'] = {},
): Promise<HTMLElement> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <form>
        <input type="hidden" name="deliveryMethodId" value="dm1" readOnly />
        <input type="radio" name="paymentMethodId" value="pm1" defaultChecked />
        <CheckoutPayerScope payers={[PAYER]}>
          <PayerSelector locale="en-US" organizationName="Buyer X" />
          <BillingFields />
          <CheckoutReview
            action={action}
            locale="en-US"
            initial={{
              selection: { deliveryMethodId: 'dm1', paymentMethodId: 'pm1', payerOrganizationId: '', billingAddressId: '' },
              result: { kind: 'ready', totals: { subtotal: 30, taxTotal: 0, deliveryTotal: 0, paymentSurcharge: 0, discountTotal: 0, total: 30, currency: 'PLN' } },
            }}
            cart={{ items: [], subtotal: { amount: 30, currency: 'PLN' } }}
            deliveryMethodCount={1}
            canTransact
            placeOrderKey="commerce.checkout.placeOrder"
            moderationMessage={null}
            quoteRequestsPresent
            creditLimit={null}
            payerCredits={payerCredits}
          />
        </CheckoutPayerScope>
      </form>,
    );
  });
  return host;
}

describe('checkout payer totals (RP-16 b)', () => {
  it('makes no additional request and shows no payer totals while the buyer pays itself', async () => {
    const action = vi.fn<CheckoutPreviewAction>();
    const view = await render(action);
    expect(action).not.toHaveBeenCalled();
    expect(view.querySelector('[data-testid="payer-totals"]')).toBeNull();
  });

  it('on choosing the payer, previews with the payer and shows net, VAT and gross', async () => {
    const action = vi.fn<CheckoutPreviewAction>(async () => ({
      kind: 'ready', totals: {
        subtotal: 39.98,
        taxTotal: 9.2,
        deliveryTotal: 0,
        paymentSurcharge: 0,
        discountTotal: 0,
        total: 49.18,
        currency: 'PLN',
      },
    }));
    const view = await render(action);
    const select = view.querySelector('select[name="payerOrganizationId"]') as HTMLSelectElement;
    await act(async () => {
      select.value = PAYER.payerOrganizationId;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(action).toHaveBeenCalledWith({
      payerOrganizationId: PAYER.payerOrganizationId,
      billingAddressId: 'pa1',
      deliveryMethodId: 'dm1',
      paymentMethodId: 'pm1',
    });
    const totals = view.querySelector('[data-testid="payer-totals"]');
    expect(totals?.textContent).toContain('9.20');
    expect(totals?.textContent).toContain('49.18');
    expect(totals?.textContent).toContain('39.98');
  });

  it('a preview that cannot be read says so, shows no stale figures and leaves the order open', async () => {
    const action = vi.fn<CheckoutPreviewAction>(async () => ({ kind: 'unavailable' }));
    const view = await render(action);
    const select = view.querySelector('select[name="payerOrganizationId"]') as HTMLSelectElement;
    await act(async () => {
      select.value = PAYER.payerOrganizationId;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(view.querySelector('[data-testid="payer-totals"]')?.textContent).toContain('could not be computed');
    expect(view.querySelector('[data-testid="payer-totals"]')?.textContent).toContain('You can still place the order');
    expect(view.textContent).not.toContain('30.00');
    expect(view.querySelector('button[type="submit"]')).toHaveProperty('disabled', false);
  });

  // Issue #3380 — the order was refused only after it was sent.
  it.each([
    ['does not cover the total', { availableAmount: 49.17, currency: 'PLN' }, "The payer's available credit does not cover this order."],
    ['is held in another currency', { availableAmount: 5000, currency: 'EUR' }, 'held in a different currency'],
    ['covers the total', { availableAmount: 49.18, currency: 'PLN' }, null],
  ])("the payer's credit %s", async (_case, credit, sentence) => {
    const action = vi.fn<CheckoutPreviewAction>(async () => ({
      kind: 'ready',
      totals: { subtotal: 39.98, taxTotal: 9.2, deliveryTotal: 0, paymentSurcharge: 0, discountTotal: 0, total: 49.18, currency: 'PLN' },
    }));
    const view = await render(action, { [PAYER.payerOrganizationId]: { ...credit, methodIds: ['pm1'] } });
    const select = view.querySelector('select[name="payerOrganizationId"]') as HTMLSelectElement;
    await act(async () => {
      select.value = PAYER.payerOrganizationId;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(view.querySelector('button[type="submit"]')).toHaveProperty('disabled', sentence !== null);
    expect(view.querySelector('#checkout-preview-status')?.textContent ?? null).toEqual(
      sentence === null ? null : expect.stringContaining(sentence),
    );
    // Right above the button it is the reason for.
    if (sentence !== null) {
      expect(view.querySelector('#checkout-preview-status')?.nextElementSibling?.querySelector('button[type="submit"]')).not.toBeNull();
    }
  });

  it("does not judge a method that does not draw on the payer's credit", async () => {
    const action = vi.fn<CheckoutPreviewAction>(async () => ({
      kind: 'ready',
      totals: { subtotal: 39.98, taxTotal: 9.2, deliveryTotal: 0, paymentSurcharge: 0, discountTotal: 0, total: 49.18, currency: 'PLN' },
    }));
    const view = await render(action, {
      [PAYER.payerOrganizationId]: { availableAmount: 1, currency: 'PLN', methodIds: ['pm-credit'] },
    });
    const select = view.querySelector('select[name="payerOrganizationId"]') as HTMLSelectElement;
    await act(async () => {
      select.value = PAYER.payerOrganizationId;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(view.querySelector('button[type="submit"]')).toHaveProperty('disabled', false);
  });
});
