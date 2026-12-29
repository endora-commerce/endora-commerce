import { ORDERS_SETTING_CODES } from '../../manifest.js';
import { SEEDED_SENT_STATUS, sentStatusCodes } from '../domain/sent-statuses.js';

/**
 * Issue #3841 — the two settings that decide when a sent order's sold pieces leave the stock,
 * read through one helper so that the status transition, the stock follow-up, the sent lines and
 * the refund mark cannot disagree about them. Both are platform-wide.
 */
export interface OrderStockSettings {
  /** `orders.stock.sent_status` and `completed`, which always counts. */
  sentStatusCodes(): Promise<ReadonlySet<string>>;
  /** `orders.stock.consume_on_sent`. */
  consumeOnSent(): Promise<boolean>;
}

/**
 * One platform-wide read of a setting; answers `undefined` when the setting cannot be read, and the
 * manifest default is used instead.
 */
export type OrderSettingRead = (code: string, kind: 'string' | 'boolean') => Promise<unknown>;

export function createOrderStockSettings(read: OrderSettingRead): OrderStockSettings {
  return {
    async sentStatusCodes() {
      const value = await read(ORDERS_SETTING_CODES.STOCK_SENT_STATUS, 'string');
      // An empty value falls back to the seeded status; a code the lifecycle no longer has
      // matches no order, and `completed` still counts (the settings screen warns about it).
      return sentStatusCodes(typeof value === 'string' && value.trim() !== '' ? value.trim() : SEEDED_SENT_STATUS);
    },
    async consumeOnSent() {
      const value = await read(ORDERS_SETTING_CODES.STOCK_CONSUME_ON_SENT, 'boolean');
      return typeof value === 'boolean' ? value : true;
    },
  };
}

/** The manifest defaults, for a caller composed without settings: `shipment_sent`, and on. */
export const DEFAULT_ORDER_STOCK_SETTINGS: OrderStockSettings = createOrderStockSettings(async () => undefined);
