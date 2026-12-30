import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { putOnShelf } from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { createMinimumProduct, minimumFixtureRun, type MinimumProductFixture } from '../../helpers/order-minimum-fixture.js';
import { clearValueOverrides } from '../../helpers/product-scope-fixture.js';
import { seedScopedValues } from '../../helpers/scoped-values.js';
import type {
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CustomerAccountReadPort,
  TemplateEmailPort,
} from '@endora-commerce/contracts';
import { AvailabilityWorker } from '../../../../packages/modules/inventory/src/backend/services/availability-worker.js';
import { AvailabilityNotificationService } from '../../../../packages/modules/inventory/src/backend/services/availability-notification-service.js';
import { AvailabilityNotification, CustomerAccount } from '../../helpers/package-entities.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';

/**
 * Feature 174 (`specs/174-product-editor-scope-switcher/` T054; FR-030, FR-031) — an operator's
 * stock alert has no channel, so it names the product by its **Global** name, never by a channel
 * or channel × language translation (`contracts/readers.md` §1, inventory = G for operator alerts).
 *
 * The buyer's back-in-stock e-mail named the product by its Global name in 174 (owner decision
 * after C1, 2026-11-03). Issue #696 stores the subscription's channel and language and names it at
 * that scope (`back-in-stock-scoped-name.test.ts`); the two back-in-stock cases below now hold the
 * other half — a subscription **without** a scope, as every row written before #696 is, keeps the
 * Global name.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
/** The warehouse `seedUs2Commerce` stocks (`backend/test/helpers/seed-commerce.ts`). */
const SEED_WAREHOUSE_ID = '00000000-0000-4000-8000-00000000d017';

describe('174 — inventory alerts name products by their Global name [integration]', () => {
  let h: BackendServerHandle;
  /** The composed transport: the back-in-stock template leaves through it (issue #1256). */
  const mailer = new InMemoryMailer();
  const RUN = minimumFixtureRun();
  let drill: MinimumProductFixture;
  const GLOBAL = `Drill X ${RUN}`;
  const sql = (query: string, params: unknown[] = []) => h.em().getConnection().execute(query, params);

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    const em = h.em();
    const vipId = (await em.findOneOrFail(SalesChannel, { code: 'pl_b2b_vip' })).id;
    drill = await createMinimumProduct(em, { sku: `S170-IN-${RUN}`, nameEn: GLOBAL, namePl: GLOBAL, channelIds: [vipId] });
    await seedScopedValues(em, drill.id, [
      { field: 'name', scope: { level: 'channel', channelId: vipId }, value: `Drill X Pro ${RUN}` },
      { field: 'name', scope: { level: 'channel_language', channelId: vipId, languageCode: 'pl-PL' }, value: `Wiertarka X Pro ${RUN}` },
    ]);
    await sql(`update products set manage_stock = true, low_stock_threshold = 5 where id = ?`, [drill.id]);
    await sql(
      `insert into stock_levels (id, product_id, warehouse_id, on_hand, reserved, created_at, updated_at)
       values (gen_random_uuid(), ?, ?, 2, 0, now(), now())`,
      [drill.id, SEED_WAREHOUSE_ID],
    );
  });

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from stock_levels where product_id = ?`, [drill.id]);
    await sql(`delete from availability_notifications where product_id = ?`, [drill.id]);
    await clearValueOverrides(h.em(), [drill.id]);
    await teardownBackendServer(h);
  });

  it('the low-stock list names the product by its Global name', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/inventory/low-stock', cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    const row = (res.json() as { items: Array<{ productId: string; productName: string }> }).items.find(
      (i) => i.productId === drill.id,
    );
    expect(row?.productName).toBe(GLOBAL);
  });

  function ports(): {
    catalogProducts: CatalogProductReadPort;
    customerAccounts: CustomerAccountReadPort;
    catalogAvailability: CatalogProductAvailabilityPort;
    templateEmail: TemplateEmailPort;
  } {
    const cradle = h.container.cradle as never as {
      catalogProductReadPort: CatalogProductReadPort;
      customerAccountReadPort: CustomerAccountReadPort;
      catalogProductAvailabilityPort: CatalogProductAvailabilityPort;
      templateEmailPort: TemplateEmailPort;
    };
    return {
      catalogProducts: cradle.catalogProductReadPort,
      customerAccounts: cradle.customerAccountReadPort,
      catalogAvailability: cradle.catalogProductAvailabilityPort,
      templateEmail: cradle.templateEmailPort,
    };
  }

  async function subscribe(): Promise<void> {
    const em = h.em();
    const customer = await em.findOneOrFail(CustomerAccount, { id: TEST_CUSTOMER_ID });
    await sql(`delete from availability_notifications where product_id = ?`, [drill.id]);
    em.create(AvailabilityNotification, {
      customerAccountId: customer.id,
      organizationId: customer.organizationId,
      productId: drill.id,
      variantId: null,
    });
    await em.flush();
  }

  it('the back-in-stock e-mail of the stock worker names an unscoped subscription\'s product by its Global name', async () => {
    await subscribe();
    mailer.sent.length = 0;
    const { catalogProducts, customerAccounts, catalogAvailability, templateEmail } = ports();
    const worker = new AvailabilityWorker(h.em, mailer, catalogProducts, customerAccounts, catalogAvailability, templateEmail, async () => []);
    await putOnShelf(h.em(), drill.id);
    expect((await worker.tellWhoCanOrder(drill.id)).notified).toBe(1);
    expect(mailer.sent[0]?.subject).toBe(`Back in stock: ${GLOBAL}`);
    expect(mailer.sent[0]?.text).toContain(`"${GLOBAL}"`);
  });

  it('the back-in-stock e-mail of the restock fan-out names an unscoped subscription\'s product by its Global name', async () => {
    await subscribe();
    mailer.sent.length = 0;
    const { catalogProducts, customerAccounts, catalogAvailability, templateEmail } = ports();
    const service = new AvailabilityNotificationService(h.em, catalogProducts, customerAccounts, catalogAvailability, async () => [], mailer, templateEmail);
    expect((await service.processRestockedFanOut({ productId: drill.id })).notified).toBe(1);
    expect(mailer.sent[0]?.subject).toBe(`Back in stock: ${GLOBAL}`);
    expect(mailer.sent[0]?.text).toContain(`"${GLOBAL}"`);
  });
});
