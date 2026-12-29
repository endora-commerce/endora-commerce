import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import type {
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CustomerAccountReadPort,
  TemplateEmailPort,
} from '@endora-commerce/contracts';
import { AvailabilityWorker } from '../../../../packages/modules/inventory/src/backend/services/availability-worker.js';
import { AvailabilityNotification, type ProductRow } from '../../helpers/package-entities.js';
import { Product } from '../../helpers/package-entities.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { createMinimumVariant } from '../../helpers/order-minimum-fixture.js';

/**
 * The container's own registrations — feature 075, Phase C. The worker takes
 * `catalog`'s and `customer_accounts`' published read ports instead of loading
 * their entities, so a hand-built worker here resolves the same gates the
 * composed module does rather than becoming a second reader of the same rows.
 */
function ports(handle: BackendServerHandle): {
  catalogProducts: CatalogProductReadPort;
  customerAccounts: CustomerAccountReadPort;
  catalogAvailability: CatalogProductAvailabilityPort;
  templateEmail: TemplateEmailPort;
} {
  const cradle = handle.container.cradle as never as {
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

/**
 * T136 / FR-061 — availability worker fans out a back-in-stock email to
 * every subscriber on a (product, variant) pair, marks the notification
 * consumed, and skips already-notified rows on a second run.
 */

describe('AvailabilityWorker.dispatchForStockIncrease', () => {
  let h: BackendServerHandle;
  /** The composed transport: the template the worker renders leaves through it (issue #1256). */
  const mailer = new InMemoryMailer();
  let worker: AvailabilityWorker;
  let product: ProductRow;
  let customer: CustomerAccount;

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    product = await h.em().findOneOrFail(Product, { sku: 'EXAMPLE-SIMPLE-001' });
    // Every fixture below stamps `organizationId: customer.organizationId`
    // beside the account: feature 087 Group B / D-187 gives this table an
    // organisation and `availability_notifications_organization_attribution_chk`
    // refuses an owned row without one, which is the stamp
    // `AvailabilityNotificationService.subscribe` writes in production. The
    // worker itself is untouched by that — it reads under `withSystemScope`, a
    // deliberate cross-tenant grant, so the fan-out still reaches every
    // organisation and these assertions mean exactly what they meant before.
    customer = await h.em().findOneOrFail(CustomerAccount, { id: TEST_CUSTOMER_ID });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  beforeEach(async () => {
    mailer.sent.length = 0;
    const { catalogProducts, customerAccounts, catalogAvailability, templateEmail } = ports(h);
    worker = new AvailabilityWorker(h.em, mailer, catalogProducts, customerAccounts, catalogAvailability, templateEmail);
    await h
      .em()
      .getConnection()
      .execute('truncate table availability_notifications cascade');
  });

  it('returns notified=0 when there are no subscriptions', async () => {
    const result = await worker.dispatchForStockIncrease({ productId: product.id });
    expect(result).toEqual({ notified: 0 });
    expect(mailer.sent).toHaveLength(0);
  });

  it('emails every subscriber and marks the notification consumed', async () => {
    const em = h.em();
    em.create(AvailabilityNotification, {
      customerAccountId: customer.id,
      organizationId: customer.organizationId,
      productId: product.id,
      variantId: null,
    });
    em.create(AvailabilityNotification, {
      customerAccountId: customer.id, // same customer subscribes twice (idempotent)
      organizationId: customer.organizationId,
      productId: product.id,
      variantId: null,
    });
    await em.flush();

    const result = await worker.dispatchForStockIncrease({ productId: product.id });
    expect(result.notified).toBe(2);
    expect(mailer.sent).toHaveLength(2);
    expect(mailer.sent[0]?.to).toBe(customer.email);
    expect(mailer.sent[0]?.subject).toMatch(/back in stock/i);

    const remaining = await h.em().find(AvailabilityNotification, {
      productId: product.id,
      notifiedAt: null,
    });
    expect(remaining).toHaveLength(0);

    // Issue #1291 — consumed means `notified`, as `processRestockedFanOut` writes it: a row left
    // `queued` beside its `notified_at` shows as waiting in the admin list and its status filter.
    const rows = (await h
      .em()
      .getConnection()
      .execute(`select status, notified_at from availability_notifications where product_id = ?`, [
        product.id,
      ])) as Array<{ status: string; notified_at: Date | null }>;
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.status).toBe('notified');
      expect(row.notified_at).not.toBeNull();
    }
  });

  it('closes a subscription whose account is gone as cancelled, the way the fan-out does (#1291)', async () => {
    const em = h.em();
    em.create(AvailabilityNotification, {
      // No foreign key holds the account id, so a deleted account leaves it dangling.
      customerAccountId: '88888888-8888-4888-8888-888888888888',
      organizationId: customer.organizationId,
      productId: product.id,
      variantId: null,
    });
    await em.flush();

    await worker.dispatchForStockIncrease({ productId: product.id });
    expect(mailer.sent).toHaveLength(0);
    const rows = (await h
      .em()
      .getConnection()
      .execute(`select status, notified_at from availability_notifications where product_id = ?`, [
        product.id,
      ])) as Array<{ status: string; notified_at: Date | null }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('cancelled');
    expect(rows[0]?.notified_at).not.toBeNull();
  });

  it('tells the others when one message fails, and only that one on another try (#3589)', async () => {
    const em = h.em();
    const addresses = ['first@example.test', 'fails@example.test', 'last@example.test'];
    for (const email of addresses) em.create(AvailabilityNotification, { email, productId: product.id, variantId: null });
    await em.flush();
    const { catalogProducts, customerAccounts, catalogAvailability, templateEmail } = ports(h);
    let broken = true;
    const failing = {
      trySend: (input) =>
        broken && input.to === 'fails@example.test' ? Promise.reject(new Error('mail server')) : templateEmail.trySend(input),
    } as TemplateEmailPort;
    const once = new AvailabilityWorker(h.em, mailer, catalogProducts, customerAccounts, catalogAvailability, failing);

    await expect(once.dispatchForStockIncrease({ productId: product.id })).rejects.toThrow('mail server');
    expect(mailer.sent.map((mail) => mail.to).sort()).toEqual(['first@example.test', 'last@example.test']);
    broken = false;
    expect(await once.dispatchForStockIncrease({ productId: product.id })).toEqual({ notified: 1 });
    expect(mailer.sent.map((mail) => mail.to)).toHaveLength(3);
    expect(mailer.sent[2]?.to).toBe('fails@example.test');
  });

  it('skips already-consumed notifications on a second run', async () => {
    const em = h.em();
    em.create(AvailabilityNotification, {
      customerAccountId: customer.id,
      organizationId: customer.organizationId,
      productId: product.id,
    });
    await em.flush();

    await worker.dispatchForStockIncrease({ productId: product.id });
    expect(mailer.sent).toHaveLength(1);

    const second = await worker.dispatchForStockIncrease({ productId: product.id });
    expect(second.notified).toBe(0);
    // No new mail dispatched on the second run.
    expect(mailer.sent).toHaveLength(1);
  });

  it('scopes to a specific variant when variantId is supplied', async () => {
    const em = h.em();
    // One of the product's variants: a request for a variant it does not have is cancelled (issue #3793).
    const variantId = await createMinimumVariant(h.em(), product.id, `AW-${randomUUID().slice(0, 8)}`);
    em.create(AvailabilityNotification, {
      customerAccountId: customer.id,
      organizationId: customer.organizationId,
      productId: product.id,
    });
    em.create(AvailabilityNotification, {
      customerAccountId: customer.id,
      organizationId: customer.organizationId,
      productId: product.id,
      variantId,
    });
    await em.flush();

    const result = await worker.dispatchForStockIncrease({
      productId: product.id,
      variantId,
    });
    expect(result.notified).toBe(1);
    expect(mailer.sent).toHaveLength(1);
    const remaining = await h
      .em()
      .find(AvailabilityNotification, { productId: product.id, notifiedAt: null });
    // The non-variant subscription is untouched.
    expect(remaining).toHaveLength(1);
    // MikroORM's forceUndefined coerces NULL → undefined on read.
    expect(remaining[0]?.variantId ?? null).toBeNull();
    await h.em().getConnection().execute('delete from product_variants where id = ?', [variantId]);
  });
});
