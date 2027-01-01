import { ERROR_CODES, type SettingWriteValidator } from '@endora-commerce/contracts';
import { HttpError, localizableError } from '@endora-commerce/platform/http';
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
      const code = typeof value === 'string' ? value.trim() : '';
      // An empty value falls back to the seeded status, and so does `cancelled`: a cancelled order
      // is no sent one, and the save refuses it ({@link createSentStatusValidator}). A code the
      // lifecycle no longer has matches no order, and `completed` still counts (the settings
      // screen warns about it).
      return sentStatusCodes(code !== '' && code !== ORDER_STATUS_CANCELLED ? code : SEEDED_SENT_STATUS);
    },
    async consumeOnSent() {
      const value = await read(ORDERS_SETTING_CODES.STOCK_CONSUME_ON_SENT, 'boolean');
      return typeof value === 'boolean' ? value : true;
    },
  };
}

/** The system status a cancellation writes; never a sent status. */
const ORDER_STATUS_CANCELLED = 'cancelled';

/**
 * Issue #3841 — the save rule of `orders.stock.sent_status`, contributed to `settings`' write
 * validators: `cancelled` is refused, since a cancelled order is no sent one. Any other code is
 * taken; one the lifecycle does not have is warned about on the settings screen.
 */
export function createSentStatusValidator(): SettingWriteValidator {
  return {
    contributorModuleId: 'orders',
    codes: [ORDERS_SETTING_CODES.STOCK_SENT_STATUS],
    validate: async ({ proposedValue }): Promise<void> => {
      if (typeof proposedValue !== 'string' || proposedValue.trim() !== ORDER_STATUS_CANCELLED) return;
      const issue = 'A cancelled order is not a sent one: choose the status in which the goods leave the warehouse.';
      throw localizableError(
        new HttpError(400, ERROR_CODES.VALIDATION_FAILED, issue, [{ path: 'value', issue }]),
        { moduleId: 'orders', key: 'settingRefusals.sentStatus' },
      );
    },
  };
}

/** The manifest defaults, for a caller composed without settings: `shipment_sent`, and on. */
export const DEFAULT_ORDER_STOCK_SETTINGS: OrderStockSettings = createOrderStockSettings(async () => undefined);
