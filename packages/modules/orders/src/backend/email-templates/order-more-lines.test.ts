import { readFileSync } from 'node:fs';

import { DEFAULT_FOOTER_BLOCK_CODE, defaultFooterTree } from '@endora-commerce/email-components/defaults/default-footer';
import { DEFAULT_HEADER_BLOCK_CODE, defaultHeaderTree } from '@endora-commerce/email-components/defaults/default-header';
import { renderDirectives } from '@endora-commerce/email-components/directives/directive-engine';
import { renderEmailHtml } from '@endora-commerce/email-components/render/render-email-html';
import { renderEmailText } from '@endora-commerce/email-components/render/render-email-text';
import { resolvePluralGroup, type PluralCategory } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';

import { ORDERS_PROSE_EN } from '../orders-prose.js';
import { noCarrierShippingLineRenderer, noGatewayPaymentLineRenderer } from './adapter-line-baselines.js';
import {
  buildOrderConfirmationEmail,
  buildOrderConfirmationVariables,
  type BuildOrderConfirmationEmailInput,
} from './order-confirmation.js';
import { ORDER_CONFIRMATION_DEFAULT } from './order-confirmation.default.js';
import {
  ORDER_EMAIL_LINES_SHOWN,
  orderLinesLeftOut,
  resolveOrderMoreLines,
  type MoreLinesTranslate,
  type OrderMoreLines,
} from './order-more-lines.js';

/**
 * Issue #3670 — a company's long order: its first lines, how many more there are, and a link to the
 * whole order. An order of a personal account, and a template's own loop, have every line.
 */
const renderers = { payment: noGatewayPaymentLineRenderer, shipping: noCarrierShippingLineRenderer };
const URL_OF_ORDER = 'https://shop.example/en/orders/0f8fad5b-d9cb-469f-a165-70867728950e';

const LONG_NAME =
  'Śruba z łbem sześciokątnym ocynkowana galwanicznie M12 × 120 mm, klasa 8.8, DIN 931, opakowanie zbiorcze 50 sztuk, Widget';
/** Gmail stops showing a message at about 102 KB. */
const GMAIL_LIMIT = 102 * 1024;

const bundle = (language: string): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;

const FORMS: PluralCategory[] = ['zero', 'one', 'two', 'few', 'many', 'other'];
const translate: MoreLinesTranslate = {
  translate: async (key, language) => bundle(language.slice(0, 2))[key] ?? `orders.${key}`,
  translatePlural: async (key, count, language) =>
    resolvePluralGroup(
      [language],
      (code) => {
        const texts = bundle(code.slice(0, 2));
        return Object.fromEntries(FORMS.flatMap((form) => (texts[`${key}.${form}`] ? [[form, texts[`${key}.${form}`]]] : [])));
      },
      count,
    )!.text.replace('{count}', String(count)),
};

const address = (company: string) => ({
  recipientName: 'Aleksandra Wiśniewska-Kowalczyk',
  companyName: company,
  taxId: '5260001246',
  street: 'ul. Przykładowa 100/200',
  city: 'Warszawa',
  postalCode: '00-001',
  country: 'PL',
  phone: '500600700',
});

const input = (lines: number, moreLines: OrderMoreLines | null, name = 'Widget'): BuildOrderConfirmationEmailInput => ({
  to: 'buyer@example.com',
  language: 'en-US',
  order: {
    id: '0f8fad5b-d9cb-469f-a165-70867728950e',
    businessId: 'ORD-1042',
    deliveryMethodSnapshot: { code: 'courier', name: 'Courier', cost: 12 },
    paymentMethodSnapshot: { code: 'cod', name: 'Cash on delivery', kind: 'pickup', adapter: 'pickup', additionalPrice: 5 },
    paymentRendererKey: null,
    subtotal: '100.00',
    taxTotal: '24.31',
    discountTotal: '0.00',
    discountNet: 0,
    deliveryTotal: '12.00',
    total: '130.00',
    side: 'net',
    subtotalGross: 123,
    deliveryNet: 9.76,
    paymentSurchargeNet: 4.06,
    vatRows: [{ taxRate: 0.23, netTotal: 113.83, vatAmount: 24.31, grossTotal: 140 }],
    currency: 'PLN',
    promotionCode: null,
    deliveryAddress: address('Hurtownia Przykładowa Sp. z o.o.'),
    billingAddress: address('Hurtownia Przykładowa Sp. z o.o.'),
  },
  moreLines,
  items: Array.from({ length: lines }, (_, i) => ({
    productSnapshot: { sku: `SKU-${i + 1}`, name: `${name} ${i + 1}.` },
    quantity: 1200,
    unitPrice: '12345.67',
    lineTotal: '14814804.00',
  })),
});

const moreFor = async (lines: number, personal: boolean | null, language = 'en-US'): Promise<OrderMoreLines | null> => {
  const leftOut = orderLinesLeftOut(lines, personal);
  return leftOut === 0 ? null : resolveOrderMoreLines(leftOut, language, translate, null, URL_OF_ORDER);
};

const embeds = {
  blocks: { [DEFAULT_HEADER_BLOCK_CODE]: defaultHeaderTree(), [DEFAULT_FOOTER_BLOCK_CODE]: defaultFooterTree() },
  templates: {},
};
const branding = { logoUrl: 'https://shop.example/logo.png', accentColor: '#123456' };

/** The e-mail as it is sent from the shipped template. */
function rendered(mail: BuildOrderConfirmationEmailInput): { html: string; text: string } {
  const tree = (ORDER_CONFIRMATION_DEFAULT.defaultContent['languages'] as Record<string, never>)['en-US']!;
  const variables = { ...buildOrderConfirmationVariables(mail, renderers), customer: { firstName: 'Aleksandra' }, branding };
  const context = { branding, embeds, language: 'en-US' };
  return {
    html: renderDirectives(renderEmailHtml(tree, context as never), variables, { escape: true }),
    text: renderDirectives(renderEmailText(tree, context as never), variables),
  };
}
const rowsOf = (body: string): number => body.match(/Widget \d+\./g)?.length ?? 0;

describe('a long order in the confirmation e-mail (#3670)', () => {
  it.each(['ch-order-a', 'ch-order-b', null] as const)('resolves count and link wording at the order channel %s (#2444)', async (channel) => {
    const scoped: MoreLinesTranslate = {
      translate: async (key, _language, _params, options) => {
        const scope = options?.channel === undefined ? 'ambient-admin' : options.channel ?? 'instance';
        return key.endsWith('.link') ? `${scope} order link` : `orders.${key}`;
      },
      translatePlural: async (_key, _count, _language, _params, options) => {
        const scope = options?.channel === undefined ? 'ambient-admin' : options.channel ?? 'instance';
        return `${scope} remaining orders`;
      },
    };
    const expected = channel ?? 'instance';
    const result = await resolveOrderMoreLines(2, 'en', scoped, channel, URL_OF_ORDER);
    expect(result).toEqual({ text: `${expected} remaining orders`, linkText: `${expected} order link`, url: URL_OF_ORDER });
  });

  it('shows a company 100 lines as it did, with no sentence', async () => {
    expect(await moreFor(100, false)).toBeNull();
    const { html, text } = rendered(input(100, null));
    expect([rowsOf(html), rowsOf(text)]).toEqual([100, 100]);
    expect(html + text).not.toMatch(/more line|whole order/);
  });

  it.each([
    [101, 'There is 1 more line.'],
    [300, 'There are 200 more lines.'],
  ])('shows a company the first 100 of %i lines, how many more there are, the link and the totals', async (lines, sentence) => {
    const mail = input(lines, await moreFor(lines, false));
    const { html, text } = rendered(mail);
    expect([rowsOf(html), rowsOf(text)]).toEqual([ORDER_EMAIL_LINES_SHOWN, ORDER_EMAIL_LINES_SHOWN]);
    expect(html).toContain(`${sentence} <a href="${URL_OF_ORDER}"`);
    expect(html).toContain('>See the whole order</a>');
    expect(text).toContain(`${sentence} See the whole order: ${URL_OF_ORDER}`);
    expect(html.indexOf('Total gross')).toBeGreaterThan(html.indexOf(sentence));
    expect(html).toContain('ul. Przykładowa 100/200');

    // The e-mail built in code, sent with `transactional_emails` off.
    const inCode = buildOrderConfirmationEmail(mail, renderers).text;
    expect(rowsOf(inCode)).toBe(100);
    expect(inCode).toContain(`${sentence} See the whole order: ${URL_OF_ORDER}`);
    expect(inCode).toContain('Total gross');
  });

  it.each([true, null])('shows every line of an order whose personal-account mark is %s', async (personal) => {
    expect(await moreFor(101, personal)).toBeNull();
    const { html, text } = rendered(input(101, null));
    expect([rowsOf(html), rowsOf(text)]).toEqual([101, 101]);
    expect(html + text).not.toMatch(/more line|whole order/);
  });

  it('gives a loop written by hand every line, and the parts of the sentence', async () => {
    const variables = buildOrderConfirmationVariables(input(300, await moreFor(300, false)), renderers);
    expect(rowsOf(renderDirectives('{{for item in order.items}}{{var item.name}}{{/for}}', variables))).toBe(300);
    expect(rowsOf(renderDirectives('{{for item in order.firstItems}}{{var item.name}}{{/for}}', variables))).toBe(100);
    expect(
      renderDirectives('{{var order.moreItemsCount}} {{var order.moreItemsLinkText}} {{var order.moreItemsUrl}}', variables),
    ).toBe(`200 See the whole order ${URL_OF_ORDER}`);
  });

  it('says it without a link when the address of the shop is not known', async () => {
    const more = await resolveOrderMoreLines(1, 'en-US', translate, null, null);
    const { html, text } = rendered(input(101, more));
    expect(html + text).toContain('There is 1 more line.');
    expect(html + text).not.toContain('See the whole order');
  });

  it.each([
    [1, 'Jest jeszcze 1 pozycja.'],
    [3, 'Są jeszcze 3 pozycje.'],
    [5, 'Jest jeszcze 5 pozycji.'],
    [22, 'Są jeszcze 22 pozycje.'],
    [200, 'Jest jeszcze 200 pozycji.'],
  ])('counts %i lines in Polish', async (count, sentence) => {
    expect(await resolveOrderMoreLines(count, 'pl-PL', translate, null, null)).toMatchObject({
      text: sentence,
      linkText: 'Zobacz całe zamówienie',
    });
  });

  it('says it in English when the bundle cannot answer', async () => {
    const broken: MoreLinesTranslate = {
      translate: async (key) => `orders.${key}`,
      translatePlural: () => Promise.reject(new Error('unreachable')),
    };
    expect(await resolveOrderMoreLines(1, 'pl-PL', broken, null, null)).toMatchObject({
      text: 'There is 1 more line.',
      linkText: 'See the whole order',
    });
    expect((await resolveOrderMoreLines(2, 'pl-PL', {}, null, null)).text).toBe('There are 2 more lines.');
  });

  it('holds the English beside the code equal to the bundle', () => {
    for (const key of ['email.moreLines.count.one', 'email.moreLines.count.other', 'email.moreLines.link'] as const) {
      expect(bundle('en')[key]).toBe(ORDERS_PROSE_EN[key]);
    }
  });

  describe('the button to withdraw from a consumer’s order', () => {
    const WITHDRAW = `${URL_OF_ORDER}/withdraw`;
    const consumer = (lines: number): BuildOrderConfirmationEmailInput => {
      const mail = input(lines, null, LONG_NAME);
      return { ...mail, order: { ...mail.order, withdrawalUrl: WITHDRAW } };
    };
    const places = (body: string): number[] => [...body.matchAll(new RegExp(WITHDRAW, 'g'))].map((match) => match.index);

    it('stands once, at the end, up to 100 lines', () => {
      const { html, text } = rendered(consumer(100));
      for (const body of [html, text]) {
        expect(places(body)).toHaveLength(1);
        expect(places(body)[0]).toBeGreaterThan(body.lastIndexOf('ul. Przykładowa 100/200'));
      }
    });

    it('stands once, above the lines, on a longer order, where every mail program shows it', () => {
      expect(rendered(consumer(101)).html.indexOf(WITHDRAW)).toBeLessThan(rendered(consumer(101)).html.indexOf('Widget 1.'));
      const { html, text } = rendered(consumer(300));
      expect(rowsOf(html)).toBe(300);
      for (const body of [html, text]) {
        expect(places(body)).toHaveLength(1);
        expect(places(body)[0]).toBeLessThan(body.indexOf('Widget 1.'));
        expect(Buffer.byteLength(body.slice(0, places(body)[0]), 'utf8')).toBeLessThan(GMAIL_LIMIT);
      }
    });

    it('gives a text that places it itself the address on every order', () => {
      for (const lines of [100, 300]) {
        expect(buildOrderConfirmationVariables(consumer(lines), renderers)).toMatchObject({ order: { withdrawalUrl: WITHDRAW } });
      }
    });
  });

  it('stays under 102 KB with 300 lines of long names, the header and the footer', async () => {
    const { html } = rendered(input(300, await moreFor(300, false), LONG_NAME));
    expect(rowsOf(html)).toBe(100);
    const size = Buffer.byteLength(html, 'utf8');
    expect(size, `${size} bytes`).toBeLessThan(GMAIL_LIMIT);
    // Room for a shop's own header, footer and more columns.
    expect(size, `${size} bytes`).toBeLessThan(75 * 1024);
  });
});
