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
import { HttpError, localizableError } from '@endora-commerce/platform/http';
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
  /** A consumer's withdrawal: its goods are the consumer's to send at once, so its address is due at once. */
  readonly consumerWithdrawal?: boolean | null;
  /** When an ordinary return or a complaint was authorized: its address is due from then on. */
  readonly authorizedAt?: Date | null;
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
 * The sentence for each field of the return address, in the form's order: a refusal names the
 * first field that is wrong, in the panel's words.
 */
const RETURN_ADDRESS_REFUSALS = {
  name: 'settingRefusals.returnAddress.name',
  company: 'settingRefusals.returnAddress.company',
  street: 'settingRefusals.returnAddress.street',
  postalCode: 'settingRefusals.returnAddress.postalCode',
  city: 'settingRefusals.returnAddress.city',
  countryCode: 'settingRefusals.returnAddress.countryCode',
  phone: 'settingRefusals.returnAddress.phone',
} as const;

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
      const field = (Object.keys(RETURN_ADDRESS_REFUSALS) as Array<keyof typeof RETURN_ADDRESS_REFUSALS>).find((key) =>
        named.some((issue) => issue.path.split('.')[0] === key),
      );
      throw localizableError(
        new HttpError(
          422,
          ERROR_CODES.VALIDATION_FAILED,
          named.length > 0
            ? `The return address is not valid: ${named.map((issue) => `${issue.path} (${issue.issue})`).join(', ')}.`
            : 'The return address must be an object with name, street, postalCode, city and countryCode, or empty.',
          issues,
        ),
        { moduleId: 'returns', key: field ? RETURN_ADDRESS_REFUSALS[field] : 'settingRefusals.returnAddress.shape' },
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

/**
 * Whether the customer still has goods to send: some are expected, and none is back or proven on
 * its way. The case knows its goods as a whole (`goodsReceivedAt`, `returnProofAt`), not line by
 * line, so the first receipt or proof ends it for the whole case.
 */
export function goodsStillToSend(rc: ReturnShippingCase): boolean {
  return !nothingComesBack(rc) && !rc.goodsReceivedAt && !rc.returnProofAt;
}

/** Whether the address is to be named: goods are to be sent, and nothing fetches them. */
function addressShown(rc: ReturnShippingCase, goodsToSend: boolean): boolean {
  return goodsToSend && !rc.returnDeliveryMethodId;
}

/** What a complaint never states; anything else states what it stated at filing. */
function statedOf(rc: ReturnShippingCase): ReturnCostBearer | null {
  return rc.kind === 'complaint' ? null : (rc.statedCostBearer ?? null);
}

/**
 * The three variables of `return_withdrawal_acknowledgement` and `return_authorized`: the address
 * on one line, or `''`, and `costByShop` / `costByCustomer` as `'yes'` or `''`. Both only while
 * goods are still to be sent: `goodsExpected` is what the caller knows of that (the statement's
 * own reading), and defaults to the case's facts; goods back or proven on their way end it either way.
 */
export function returnShippingVariables(
  rc: ReturnShippingCase,
  address: ReturnAddressSnapshot | null,
  language: string,
  goodsExpected: boolean = !nothingComesBack(rc),
): { returnAddress: string; costByShop: string; costByCustomer: string } {
  const toSend = goodsExpected && goodsStillToSend(rc);
  const stated = toSend ? statedOf(rc) : null;
  return {
    returnAddress: address && addressShown(rc, toSend) ? formatReturnAddress(address, language) : '',
    costByShop: stated === 'shop' ? 'yes' : '',
    costByCustomer: stated === 'customer' ? 'yes' : '',
  };
}

/**
 * The case page's `returnShipping`: absent on a closed or settled case, once no goods are still to
 * be sent, and when there is nothing to say; each key left out on its own. The address of an
 * ordinary return or a complaint waits for its authorization — before it, the shop has not yet
 * agreed to take the goods back — while a consumer's withdrawal names it at once.
 */
export function returnShippingOf(
  rc: ReturnShippingCase,
  address: ReturnAddressSnapshot | null,
  opts: { closed: boolean },
): ReturnShipping | null {
  if (opts.closed || !goodsStillToSend(rc)) return null;
  const addressDue = rc.consumerWithdrawal === true || rc.authorizedAt != null;
  const shownAddress = address && addressDue && addressShown(rc, true) ? address : null;
  const stated = statedOf(rc);
  if (!shownAddress && !stated) return null;
  return { ...(shownAddress ? { address: shownAddress } : {}), ...(stated ? { costBearer: stated } : {}) };
}
