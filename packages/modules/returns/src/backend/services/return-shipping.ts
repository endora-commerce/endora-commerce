import { z } from 'zod';
import {
  ERROR_CODES,
  returnAddressSnapshotSchema,
  returnShippingCostSettingSchema,
  type ReturnAddressSnapshot,
  type ReturnCostBearer,
  type ReturnShipping,
  type ReturnShippingCostSetting,
  type SettingWriteValidator,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { RETURNS_SETTING_CODES } from '../../manifest.js';
import { nothingComesBack } from '../domain/reimbursement-deadline.js';

/**
 * How the goods of a case travel back (issues #3777 and #3896): the shop's return address, read
 * whenever it is shown, and who pays for sending the goods, as the case stated it when it was filed
 * (`ReturnCase.statedCostBearer`, from `domain/return-cost.ts`). The e-mails and the case page ask
 * the same two questions here, so they never say different things.
 */

/** What the two answers read of a case. */
export interface ReturnShippingCase {
  readonly kind: 'return' | 'complaint';
  /** What the case told its customer when it was filed; `null` = nothing (also on a case filed before). */
  readonly statedCostBearer?: ReturnCostBearer | null;
  /** A return delivery method fetches the goods (a courier, a locker): no address to send them to. */
  readonly returnDeliveryMethodId?: string | null;
  readonly goodsNotExpected?: boolean;
  readonly goodsReceivedAt?: Date | null;
  readonly returnProofAt?: Date | null;
}

export type ReturnAddressLog = (message: string, context: Record<string, unknown>) => void;

/**
 * `returns.return_address` for a sales channel: the channel's own value, else the shop-wide one.
 * A value that is no address — written around the validator, straight into the table — counts as
 * not set and is logged, as is a setting that cannot be read: no case waits for an address.
 */
export function createReturnAddressReader(
  settings: Pick<SettingsReadPort, 'get'>,
  log: ReturnAddressLog = (message, context) => console.warn(message, context),
): (salesChannelId: string) => Promise<ReturnAddressSnapshot | null> {
  return async (salesChannelId) => {
    let value: unknown;
    try {
      value = await settings.get(RETURNS_SETTING_CODES.RETURN_ADDRESS, salesChannelId, z.unknown());
    } catch (error) {
      log(`[returns] ${RETURNS_SETTING_CODES.RETURN_ADDRESS} could not be read; no return address is shown`, {
        salesChannelId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
    if (isEmptyAddress(value)) return null;
    const parsed = returnAddressSnapshotSchema.safeParse(value);
    if (parsed.success) return parsed.data;
    log(`[returns] ${RETURNS_SETTING_CODES.RETURN_ADDRESS} holds no valid address; no return address is shown`, {
      salesChannelId,
      fields: parsed.error.issues.map((issue) => issue.path.join('.')),
    });
    return null;
  };
}

/** No address: the setting's default `{}`, or `null`. */
function isEmptyAddress(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'object' && !Array.isArray(value) && Object.keys(value as object).length === 0)
  );
}

/** `returns.return_shipping_cost_bearer` for a sales channel; anything unreadable states nothing. */
export function createReturnCostSettingReader(
  settings: Pick<SettingsReadPort, 'get'>,
): (salesChannelId: string) => Promise<ReturnShippingCostSetting> {
  return async (salesChannelId) => {
    try {
      const value = await settings.get(RETURNS_SETTING_CODES.RETURN_SHIPPING_COST_BEARER, salesChannelId, z.unknown());
      const parsed = returnShippingCostSettingSchema.safeParse(value);
      return parsed.success ? parsed.data : 'unstated';
    } catch {
      return 'unstated';
    }
  };
}

/**
 * Refuses a `returns.return_address` that is no address when it is saved, naming the field
 * (issue #3777). `{}` or `null` clears it.
 */
export function createReturnAddressValidator(): SettingWriteValidator {
  return {
    contributorModuleId: 'returns',
    codes: [RETURNS_SETTING_CODES.RETURN_ADDRESS],
    validate: async (input) => {
      if (isEmptyAddress(input.proposedValue)) return;
      const parsed = returnAddressSnapshotSchema.safeParse(input.proposedValue);
      if (parsed.success) return;
      const issues = parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), issue: issue.message }));
      const named = issues.filter((issue) => issue.path !== '');
      throw new HttpError(
        422,
        ERROR_CODES.VALIDATION_FAILED,
        named.length > 0
          ? `The return address is not valid: ${named.map((issue) => `${issue.path} (${issue.issue})`).join(', ')}.`
          : 'The return address must be an object with name, street, postalCode, city and countryCode, or empty.',
        issues,
      );
    },
  };
}

/** The address on one line, the country named in `language`: what the e-mails say. Never the telephone. */
export function formatReturnAddress(address: ReturnAddressSnapshot, language: string): string {
  return [
    address.name,
    address.company,
    address.street,
    `${address.postalCode} ${address.city}`,
    countryName(address.countryCode, language),
  ]
    .filter((part): part is string => typeof part === 'string' && part.trim() !== '')
    .join(', ');
}

function countryName(code: string, language: string): string {
  try {
    return new Intl.DisplayNames([language, 'en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Whether the address is to be named: goods are to be sent, and nothing fetches them. */
function addressShown(rc: ReturnShippingCase, goodsExpected: boolean): boolean {
  return goodsExpected && !rc.returnDeliveryMethodId;
}

/** What a complaint never states; anything else states what it stated at filing. */
function statedOf(rc: ReturnShippingCase): ReturnCostBearer | null {
  return rc.kind === 'complaint' ? null : (rc.statedCostBearer ?? null);
}

/**
 * The three variables of `return_withdrawal_acknowledgement` and `return_authorized`: the address
 * on one line, or `''`, and `costByShop` / `costByCustomer` as `'yes'` or `''`. `goodsExpected`
 * defaults to the case's own facts (`nothingComesBack`).
 */
export function returnShippingVariables(
  rc: ReturnShippingCase,
  address: ReturnAddressSnapshot | null,
  language: string,
  goodsExpected: boolean = !nothingComesBack(rc),
): { returnAddress: string; costByShop: string; costByCustomer: string } {
  const stated = statedOf(rc);
  return {
    returnAddress: address && addressShown(rc, goodsExpected) ? formatReturnAddress(address, language) : '',
    costByShop: stated === 'shop' ? 'yes' : '',
    costByCustomer: stated === 'customer' ? 'yes' : '',
  };
}

/**
 * The case page's `returnShipping`: absent on a closed or settled case, and when there is nothing
 * to say; each key left out on its own.
 */
export function returnShippingOf(
  rc: ReturnShippingCase,
  address: ReturnAddressSnapshot | null,
  opts: { closed: boolean },
): ReturnShipping | null {
  if (opts.closed) return null;
  const shownAddress = address && addressShown(rc, !nothingComesBack(rc)) ? address : null;
  const stated = statedOf(rc);
  if (!shownAddress && !stated) return null;
  return { ...(shownAddress ? { address: shownAddress } : {}), ...(stated ? { costBearer: stated } : {}) };
}
