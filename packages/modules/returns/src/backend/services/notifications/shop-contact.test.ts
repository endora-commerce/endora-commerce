import { describe, expect, it } from 'vitest';
import { createShopContactReader } from './shop-contact.js';

describe('createShopContactReader (#905)', () => {
  const contact = (values: Record<string, unknown>) =>
    createShopContactReader({
      getMany: async (codes: readonly string[]) =>
        new Map(codes.map((code) => [code, code in values ? { ok: true, value: values[code] } : { ok: false }])),
    } as never)('ch-1');

  it.each([
    ['the customer service address and the telephone', { 'shop.support_email': 'help@shop.example', 'shop.contact_email': 'info@shop.example', 'shop.phone': '+48 22 000 00 00' }, 'help@shop.example, +48 22 000 00 00'],
    ['the main address without one for customer service', { 'shop.support_email': ' ', 'shop.contact_email': 'info@shop.example' }, 'info@shop.example'],
    ['only a telephone', { 'shop.phone': '22 000 00 00' }, '22 000 00 00'],
    ['nothing', {}, ''],
  ])('names %s', async (_what, values, expected) => {
    expect(await contact(values)).toBe(expected);
  });
});
