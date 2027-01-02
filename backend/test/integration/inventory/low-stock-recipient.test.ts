import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_WAREHOUSE_ID } from '@endora-commerce/mod-inventory/backend';
import type { LowStockAlertService } from '../../../../packages/modules/inventory/src/backend/services/low-stock-alert-service.js';
import { putOnShelf } from '../../helpers/seed-commerce.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { buyerChannelIds, createMinimumProduct, minimumFixtureRun } from '../../helpers/order-minimum-fixture.js';

/**
 * Issue #3898 — who gets the low-stock e-mails: the address set in the panel, else the environment
 * variable. Asked of the service the application composes, because that composition is what left the
 * address in the panel unread: the alert, the digest and the variant report went nowhere.
 */
const CODE = 'inventory.low_stock_alert_recipient_email';

describe('the recipient of the low-stock e-mails [integration]', () => {
  let h: BackendServerHandle;
  const RUN = minimumFixtureRun();
  let productId: string;
  let inPanel: string;
  let inEnvironment: string;

  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(text, params)) as T[];
  const alerts = (): LowStockAlertService =>
    (h.container.cradle as never as { inventory: { handle: { lowStockAlertService: LowStockAlertService } } }).inventory.handle.lowStockAlertService;
  async function setRecipient(address: string): Promise<void> {
    await sql(`update "settings" set "global_value" = ?::jsonb where "code" = ?`, [JSON.stringify(address), CODE]);
    await h.settings.cache.invalidate(CODE);
  }
  const sentTo = async (address: string): Promise<string[]> =>
    (await sql<{ kind: string }>(`select "kind" from "email_deliveries" where "recipient" = ? order by "kind"`, [address])).map((row) => row.kind);

  /** The three e-mails: one product's alert, the digest of a run and the variant report. */
  async function sendEach(): Promise<void> {
    await alerts().handleAdjusted({ productId, warehouseId: DEFAULT_WAREHOUSE_ID, variantId: null, before: 9, after: 2 });
    await alerts().sendDigest(randomUUID(), [{ productId, before: 9, after: 2 }]);
    const none = { count: 0, skus: [] };
    await alerts().sendVariantStockReport(
      randomUUID(),
      'MAIN',
      { switchedToPerVariant: { count: 1, skus: ['TEE'] }, stockLeftElsewhere: none, partialProducts: none, variantsNotInRun: none, ignoredProductQuantities: none },
      null,
    );
  }
  const ALL = ['low_stock_alert', 'low_stock_digest', 'stock_sync_variants'];

  beforeAll(async () => {
    h = await setupBackendServer();
    const sku = `LR-${RUN}`;
    ({ id: productId } = await createMinimumProduct(h.em(), {
      sku,
      nameEn: `Item ${sku}`,
      namePl: `Towar ${sku}`,
      type: 'simple',
      channelIds: await buyerChannelIds(h.em()),
    }));
    await sql(`update "products" set "manage_stock" = true, "low_stock_threshold" = 5 where "id" = ?`, [productId]);
    await putOnShelf(h.em(), productId, 2);
  });
  afterAll(async () => {
    if (!h) return;
    await setRecipient('');
    await teardownBackendServer(h);
  });
  beforeEach(() => {
    inPanel = `panel-${randomUUID()}@example.test`;
    inEnvironment = `env-${randomUUID()}@example.test`;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('is the address set in the panel, with no environment variable', async () => {
    vi.stubEnv('INVENTORY_LOW_STOCK_RECIPIENT', undefined);
    await setRecipient(inPanel);
    await sendEach();
    expect(await sentTo(inPanel)).toEqual(ALL);
  });

  it('is the address set in the panel when both are set', async () => {
    vi.stubEnv('INVENTORY_LOW_STOCK_RECIPIENT', inEnvironment);
    await setRecipient(inPanel);
    await sendEach();
    expect(await sentTo(inPanel)).toEqual(ALL);
    expect(await sentTo(inEnvironment)).toEqual([]);
  });

  it('is the environment variable while the setting is empty', async () => {
    vi.stubEnv('INVENTORY_LOW_STOCK_RECIPIENT', inEnvironment);
    await setRecipient('');
    await sendEach();
    expect(await sentTo(inEnvironment)).toEqual(ALL);
  });

  it('counts the value of the default sales channel, not another channel`s', async () => {
    vi.stubEnv('INVENTORY_LOW_STOCK_RECIPIENT', undefined);
    await setRecipient(inEnvironment);
    const channels = await sql<{ id: string; system_default: boolean }>(`select "id", "system_default" from "sales_channels"`);
    const own = new Map(channels.map((channel) => [channel.id, channel.system_default ? inPanel : `other-${randomUUID()}@example.test`]));
    try {
      for (const [channelId, address] of own) {
        await sql(
          `insert into "setting_values" ("id", "setting_id", "sales_channel_id", "value", "created_at", "updated_at")
             select gen_random_uuid(), "id", ?, ?::jsonb, now(), now() from "settings" where "code" = ?`,
          [channelId, JSON.stringify(address), CODE],
        );
      }
      await h.settings.cache.invalidate(CODE);
      await sendEach();
      for (const address of [inEnvironment, ...own.values()]) expect(await sentTo(address)).toEqual(address === inPanel ? ALL : []);
    } finally {
      await sql(`delete from "setting_values" where "setting_id" = (select "id" from "settings" where "code" = ?)`, [CODE]);
      await h.settings.cache.invalidate(CODE);
    }
  });
});
