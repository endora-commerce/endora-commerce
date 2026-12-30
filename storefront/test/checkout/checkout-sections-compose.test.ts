import { describe, expect, it } from 'vitest';
import { composeCheckoutSections } from '../../lib/checkout/sections/compose';
import { defineCheckoutSection, type CheckoutSection } from '../../lib/checkout/sections/contract';
import { TEMPLATE_CHECKOUT_SECTIONS } from '../../lib/checkout/sections';
import { hiddenSections, localSections } from '../../lib/checkout/local-sections';

/**
 * Issue #2681 — how the checkout's sections are listed: the template's own and the shop's own,
 * one sort by `order` then `id`, and every refusal made when the list is composed rather than when
 * a buyer meets it.
 */
const section = (id: string, order: number, fields: readonly string[] = []): CheckoutSection =>
  defineCheckoutSection({ id, order, fields, load: async () => null, render: () => null });

const ids = (sections: readonly CheckoutSection[]) => sections.map((each) => each.id);

describe('composeCheckoutSections', () => {
  it('sorts template and shop sections together by order, then by id', () => {
    const composed = composeCheckoutSections({
      template: [section('product_reviews.requestConsent', 100, ['reviewRequestConsent']), section('b_mod.second', 50)],
      local: [section('a_mod.first', 50), section('shop.beforeAll', 10), section('shop.afterConsent', 150)],
      hidden: [],
    });
    expect(ids(composed)).toEqual([
      'shop.beforeAll',
      'a_mod.first',
      'b_mod.second',
      'product_reviews.requestConsent',
      'shop.afterConsent',
    ]);
  });

  it('removes the sections the shop hides, template ones included', () => {
    const composed = composeCheckoutSections({
      template: [section('product_reviews.requestConsent', 100), section('b_mod.second', 50)],
      local: [section('shop.note', 10)],
      hidden: ['product_reviews.requestConsent', 'shop.note'],
    });
    expect(ids(composed)).toEqual(['b_mod.second']);
  });

  it('refuses two sections with one id', () => {
    expect(() =>
      composeCheckoutSections({ template: [section('acme.note', 1)], local: [section('acme.note', 2)], hidden: [] }),
    ).toThrow(/acme\.note/);
  });

  it.each(['acme', 'Acme.note', 'acme.Note', 'acme.note.more', '_acme.note', 'acme.gift-note'])('refuses the id %s', (id) => {
    expect(() => composeCheckoutSections({ template: [], local: [section(id, 1)], hidden: [] })).toThrow(/id/);
  });

  it.each([
    'customerNote',
    'deliveryMethodId',
    'paymentMethodId',
    'promotionCode',
    'expectedTotal',
    'delivery_street',
    'billing_city',
    'shippingAdapterData.targetPoint',
    'kept.deliveryPointId',
    'deliveryPointId',
  ])('refuses a field the core checkout uses: %s', (field) => {
    expect(() => composeCheckoutSections({ template: [], local: [section('acme.note', 1, [field])], hidden: [] })).toThrow(
      new RegExp(field.replace('.', '\\.')),
    );
  });

  it('refuses a field another section uses', () => {
    expect(() =>
      composeCheckoutSections({
        template: [section('product_reviews.requestConsent', 100, ['reviewRequestConsent'])],
        local: [section('acme.note', 1, ['reviewRequestConsent'])],
        hidden: [],
      }),
    ).toThrow(/reviewRequestConsent/);
  });
});

describe('the lists this template ships', () => {
  it('holds the review-request consent, shown to the customer acting for themselves only', () => {
    expect(ids(TEMPLATE_CHECKOUT_SECTIONS)).toEqual(['product_reviews.requestConsent']);
    const consent = TEMPLATE_CHECKOUT_SECTIONS[0]!;
    expect(consent.buyerOnly).toBe(true);
    expect(consent.fields).toEqual(['reviewRequestConsent', 'reviewRequestConsentTextHash']);
    expect(consent.extension).toBeUndefined();
  });

  it('scaffolds the shop’s own file empty', () => {
    expect(localSections).toEqual([]);
    expect(hiddenSections).toEqual([]);
    expect(ids(composeCheckoutSections({ template: TEMPLATE_CHECKOUT_SECTIONS, local: localSections, hidden: hiddenSections }))).toEqual([
      'product_reviews.requestConsent',
    ]);
  });
});
