import { vi } from 'vitest';
import { z } from 'zod';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { QUOTE_REQUESTS_SETTING_CODES } from '../../../packages/modules/quote_requests/src/manifest.js';
import type { BackendServerHandle } from './test-server.js';

/**
 * `specs/205-quote-conversion-line-consolidation/` — fixtures for a quote whose lines repeat one
 * product, walked through the routes a buyer and an operator use (raised by the buyer, priced and
 * grouped by the operator, accepted by the buyer), and the switch that merges them at conversion.
 *
 * The flow follows `acceptedQuoteRequest` (`quote-conversion.ts`) and the grouped quote of
 * `test/integration/orders/place-order-quote-groups.test.ts`, which is copied rather than imported:
 * that file is a regression this feature must leave untouched.
 */

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const ACTOR = { actorAdminUserId: null };

export const CONSOLIDATE_LINES_SETTING = QUOTE_REQUESTS_SETTING_CODES.CONSOLIDATE_LINES_ON_CONVERSION;

/**
 * Wait until the settings read port — the one the conversion reads through — answers `value` for
 * every channel in `channelIds`. A write invalidates the read-through cache asynchronously, so a
 * fixed sleep would be a race; this polls, and fails with the last answer after a bounded time.
 */
async function untilEffective(h: BackendServerHandle, value: boolean, channelIds: readonly string[]): Promise<void> {
  const port = h.container.resolve('settingsReadPort') as SettingsReadPort;
  await vi.waitFor(
    async () => {
      for (const channelId of channelIds) {
        const read = await port.get(CONSOLIDATE_LINES_SETTING, channelId, z.boolean());
        if (read !== value) throw new Error(`${CONSOLIDATE_LINES_SETTING} reads ${read} on ${channelId}, waiting for ${value}`);
      }
    },
    { timeout: 5_000, interval: 20 },
  );
}

const sql = <T extends object>(h: BackendServerHandle, query: string, params: unknown[]) =>
  h.em().getConnection().execute<T[]>(query, params);

/** The ids of the channels named by `codes`. */
async function channelIdsOf(h: BackendServerHandle, codes: readonly string[]): Promise<string[]> {
  const rows = await sql<{ id: string }>(h, `select "id" from "sales_channels" where "code" in (?)`, [codes]);
  if (rows.length !== codes.length) throw new Error(`channelIdsOf: not every code names a channel: ${codes.join(', ')}`);
  return rows.map((row) => row.id);
}

/** The channels holding no value of their own for the setting: the ones a platform-wide write reaches. */
async function channelsInheriting(h: BackendServerHandle): Promise<string[]> {
  const rows = await sql<{ id: string }>(
    h,
    `select sc."id" from "sales_channels" sc
      where not exists (
        select 1 from "setting_values" sv join "settings" s on s."id" = sv."setting_id"
         where s."code" = ? and sv."sales_channel_id" = sc."id")`,
    [CONSOLIDATE_LINES_SETTING],
  );
  return rows.map((row) => row.id);
}

/**
 * Switch line consolidation for every channel, or — with `channelCodes` — for those channels only
 * (a per-channel value over whatever the platform-wide one is).
 */
export async function setConsolidation(h: BackendServerHandle, value: boolean, channelCodes?: string[]): Promise<void> {
  if (channelCodes && channelCodes.length > 0) {
    await h.settings.adminService.setValueForSubset(CONSOLIDATE_LINES_SETTING, channelCodes, value, null, ACTOR);
    await untilEffective(h, value, await channelIdsOf(h, channelCodes));
  } else {
    await h.settings.adminService.setValueForAllChannels(CONSOLIDATE_LINES_SETTING, value, null, ACTOR);
    await untilEffective(h, value, await channelsInheriting(h));
  }
}

/**
 * Back to the default: platform-wide `false`, and every per-channel value named in `channelCodes`
 * removed. Every file that switches the setting on calls this after each case, so the two
 * untouched regression files never run beside a value left on.
 */
export async function resetConsolidation(h: BackendServerHandle, channelCodes: string[] = []): Promise<void> {
  if (channelCodes.length > 0) {
    await h.settings.adminService.resetValuesForSubset(CONSOLIDATE_LINES_SETTING, channelCodes, ACTOR);
  }
  await h.settings.adminService.setValueForAllChannels(CONSOLIDATE_LINES_SETTING, false, null, ACTOR);
  await untilEffective(h, false, await channelsInheriting(h));
}

export interface MultiLineQuoteItem {
  productId: string;
  /** Base pieces. With `packagingUnitId`, a multiple of the unit's base quantity. */
  quantity: number;
  agreedUnitPrice: number;
  groupKey?: string | null;
  packagingUnitId?: string;
  /** `specs/208-quote-line-editing/` — the representative's description, set when the operator prices. */
  lineDescription?: string;
}

/**
 * An accepted (`Approved`) quote of the test buyer with `items` in that order, optionally in
 * `groups`. The buyer raises the lines (so a line may name its packaging unit), the operator prices
 * and groups each stored line by its id (so the unit is kept), and the buyer accepts the offer.
 * `headers` reach the buyer's create, e.g. `x-sales-channel` to raise it on another channel.
 */
export async function acceptedMultiLineQuote(
  h: BackendServerHandle,
  layout: { groups?: Array<{ key: string; name: string }>; items: MultiLineQuoteItem[] },
  options: { headers?: Record<string, string>; customer?: Record<string, string> } = {},
): Promise<string> {
  const customer = options.customer ?? CUSTOMER;
  const created = await h.app.inject({
    method: 'POST',
    url: '/api/v1/quote-requests',
    cookies: customer,
    ...(options.headers ? { headers: options.headers } : {}),
    payload: {
      items: layout.items.map(({ productId, quantity, packagingUnitId }) => ({
        productId,
        quantity,
        desiredUnitPrice: 20,
        ...(packagingUnitId ? { packagingUnitId } : {}),
      })),
    },
  });
  if (created.statusCode !== 201) throw new Error(`acceptedMultiLineQuote (create): ${created.statusCode} ${created.body}`);
  const rfq = (created.json() as { data: { id: string; version: number; items: Array<{ id: string; productId: string }> } })
    .data;
  if (rfq.items.length !== layout.items.length || rfq.items.some((line, i) => line.productId !== layout.items[i]!.productId)) {
    throw new Error(`acceptedMultiLineQuote (create): lines not stored in the order sent: ${JSON.stringify(rfq.items)}`);
  }

  const priced = await h.app.inject({
    method: 'PATCH',
    url: `/api/v1/admin/quote-requests/${rfq.id}`,
    cookies: ADMIN,
    headers: { 'if-match': `"${rfq.version}"` },
    payload: {
      ...(layout.groups ? { groups: layout.groups } : {}),
      items: layout.items.map((item, i) => ({
        id: rfq.items[i]!.id,
        productId: item.productId,
        quantity: item.quantity,
        agreedUnitPrice: item.agreedUnitPrice,
        ...(item.groupKey !== undefined ? { groupKey: item.groupKey } : {}),
        ...(item.lineDescription !== undefined ? { lineDescription: item.lineDescription } : {}),
      })),
    },
  });
  if (priced.statusCode !== 200) throw new Error(`acceptedMultiLineQuote (price): ${priced.statusCode} ${priced.body}`);

  const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${rfq.id}`, cookies: customer });
  const { currentRevisionNumber } = (detail.json() as { data: { currentRevisionNumber: number } }).data;
  const accepted = await h.app.inject({
    method: 'POST',
    url: `/api/v1/quote-requests/${rfq.id}/accept-revision`,
    cookies: customer,
    payload: { expectedRevisionNumber: currentRevisionNumber },
  });
  if (accepted.statusCode !== 200) throw new Error(`acceptedMultiLineQuote (accept): ${accepted.statusCode} ${accepted.body}`);
  return rfq.id;
}

export interface BasketLine {
  productId: string;
  quantity: number;
  /** As stored, `numeric(14,4)` text. */
  unitPrice: string;
  agreedQuantity: number | null;
  packagingUnitId: string | null;
}

/**
 * A basket's lines in the order the basket shows them (`created_at`, `id`, as `carts` reads them):
 * the basket `cartId`, or the active basket of `owner` (on `salesChannelId`, when given).
 */
export async function basketLines(
  h: BackendServerHandle,
  basket: string | { customerAccountId: string; salesChannelId?: string },
): Promise<BasketLine[]> {
  const where =
    typeof basket === 'string'
      ? { sql: `ci."cart_id" = ?`, params: [basket] }
      : {
          sql:
            `c."customer_account_id" = ? and c."status" = 'active'` +
            (basket.salesChannelId ? ` and c."sales_channel_id" = ?` : ''),
          params: basket.salesChannelId ? [basket.customerAccountId, basket.salesChannelId] : [basket.customerAccountId],
        };
  const rows = await h
    .em()
    .getConnection()
    .execute<
      Array<{
        product_id: string;
        quantity: number;
        unit_price: string;
        agreed_quantity: number | null;
        packaging_unit_id: string | null;
      }>
    >(
      `select ci."product_id", ci."quantity", ci."unit_price", ci."agreed_quantity", ci."packaging_unit_id"
         from "cart_items" ci join "carts" c on c."id" = ci."cart_id"
        where ${where.sql}
        order by ci."created_at" asc, ci."id" asc`,
      where.params,
    );
  return rows.map((row) => ({
    productId: row.product_id,
    quantity: Number(row.quantity),
    unitPrice: String(row.unit_price),
    agreedQuantity: row.agreed_quantity === null ? null : Number(row.agreed_quantity),
    packagingUnitId: row.packaging_unit_id,
  }));
}
