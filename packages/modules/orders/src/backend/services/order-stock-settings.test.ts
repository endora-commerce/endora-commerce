import { describe, expect, it } from 'vitest';
import { createOrderStockSettings, createSentStatusValidator, DEFAULT_ORDER_STOCK_SETTINGS } from './order-stock-settings.js';
import { manifest } from '../../manifest.js';

const reading = (values: Record<string, unknown>) =>
  createOrderStockSettings(async (code) => values[code]);

/** Issue #3841 — when a sent order's pieces leave the stock. */
describe('order stock settings', () => {
  it('declares both settings, platform-wide, with their defaults', () => {
    const settings = manifest.settings?.settings ?? [];
    const sent = settings.find((s) => s.code === 'orders.stock.sent_status');
    const consume = settings.find((s) => s.code === 'orders.stock.consume_on_sent');
    expect(sent).toMatchObject({ valueType: 'string', defaultValue: 'shipment_sent', referenceSource: 'orders.status' });
    expect(consume).toMatchObject({ valueType: 'boolean', defaultValue: true });
  });

  it('answers the seeded sent status and completed by default', async () => {
    expect([...(await DEFAULT_ORDER_STOCK_SETTINGS.sentStatusCodes())].sort()).toEqual(['completed', 'shipment_sent']);
    expect(await DEFAULT_ORDER_STOCK_SETTINGS.consumeOnSent()).toBe(true);
  });

  it('reads the configured sent status, and keeps completed beside it', async () => {
    const settings = reading({ 'orders.stock.sent_status': 'dispatched' });
    expect([...(await settings.sentStatusCodes())].sort()).toEqual(['completed', 'dispatched']);
  });

  it('keeps completed when the configured status no longer exists in the lifecycle', async () => {
    const settings = reading({ 'orders.stock.sent_status': 'deleted_status' });
    const codes = await settings.sentStatusCodes();
    expect(codes.has('completed')).toBe(true);
    expect(codes.has('deleted_status')).toBe(true);
  });

  it('falls back to the seeded status for an empty value', async () => {
    const settings = reading({ 'orders.stock.sent_status': '  ' });
    expect([...(await settings.sentStatusCodes())].sort()).toEqual(['completed', 'shipment_sent']);
  });

  // The coordinator's review: a cancelled order is not a sent one.
  it('treats cancelled as not configured, and falls back to the seeded status', async () => {
    for (const value of ['cancelled', ' cancelled ']) {
      const settings = reading({ 'orders.stock.sent_status': value });
      expect([...(await settings.sentStatusCodes())].sort()).toEqual(['completed', 'shipment_sent']);
    }
  });

  it('refuses cancelled when the setting is saved, through the settings write validators', async () => {
    const validator = createSentStatusValidator();
    expect(validator).toMatchObject({ contributorModuleId: 'orders', codes: ['orders.stock.sent_status'] });
    const validate = (proposedValue: unknown) => validator.validate({ code: 'orders.stock.sent_status', proposedValue } as never);
    await expect(validate('cancelled')).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
    await expect(validate('shipment_sent')).resolves.toBeUndefined();
    await expect(validate('')).resolves.toBeUndefined();
    await expect(validate(null)).resolves.toBeUndefined();
  });

  it('reads the switch, and treats an unreadable value as on', async () => {
    expect(await reading({ 'orders.stock.consume_on_sent': false }).consumeOnSent()).toBe(false);
    expect(await reading({ 'orders.stock.consume_on_sent': 'nonsense' }).consumeOnSent()).toBe(true);
  });
});
