import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CustomerAccountReadPort,
  TemplateEmailPort,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { buyerChannelIds, createMinimumProduct, createMinimumVariant, minimumFixtureRun } from '../../helpers/order-minimum-fixture.js';
import { AvailabilityWorker } from '../../../../packages/modules/inventory/src/backend/services/availability-worker.js';
import { retireAllDeletedVariants, retireDeletedVariants } from '../../../../packages/modules/inventory/src/backend/services/retired-variants.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';

/**
 * Issue #3793 — a back-in-stock request for a variant the product no longer has is neither sent
 * nor left queued for ever: it is cancelled, without an e-mail. A restock with shared stock tells
 * only whoever waits for a variant the product still has, or for no variant; the clean-up that
 * follows a variant's deletion cancels the requests for it, which covers stock per variant, where
 * no restock ever reaches them.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };

interface Shirt {
  id: string;
  sku: string;
  red: string;
  blue: string;
}

describe('back-in-stock requests for a deleted variant (issue #3793) [integration]', () => {
  let h: BackendServerHandle;
  const mailer = new InMemoryMailer();
  const RUN = minimumFixtureRun();
  let channels: string[] = [];
  let seq = 0;

  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(text, params)) as T[];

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

  function workerWith(overrides: { catalogProducts?: CatalogProductReadPort; templateEmail?: TemplateEmailPort } = {}): AvailabilityWorker {
    const p = ports();
    return new AvailabilityWorker(
      h.em,
      mailer,
      overrides.catalogProducts ?? p.catalogProducts,
      p.customerAccounts,
      p.catalogAvailability,
      overrides.templateEmail ?? p.templateEmail,
    );
  }

  /** `target` with `method` answered by `replacement`; everything else as it is. */
  function replacing<T extends object>(target: T, method: keyof T & string, replacement: (...args: never[]) => unknown): T {
    return new Proxy(target, {
      get(object, prop, receiver) {
        if (prop === method) return replacement;
        const value = Reflect.get(object, prop, receiver) as unknown;
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(object) : value;
      },
    });
  }

  /** A gate a test opens: `reached` resolves when the code under test arrives at it. */
  function gate(): { reached: Promise<void>; arrive: () => void; wait: Promise<void>; open: () => void } {
    let arrive!: () => void;
    const reached = new Promise<void>((resolve) => (arrive = resolve));
    let open!: () => void;
    const wait = new Promise<void>((resolve) => (open = resolve));
    return { reached, arrive, wait, open };
  }

  async function createShirt(): Promise<Shirt> {
    seq += 1;
    const sku = `DVR-${RUN}-${seq}`;
    const { id } = await createMinimumProduct(h.em(), {
      sku,
      nameEn: `Shirt ${RUN} ${seq}`,
      namePl: `Koszulka ${RUN} ${seq}`,
      type: 'configurable',
      channelIds: channels,
    });
    return { id, sku, red: await createMinimumVariant(h.em(), id, `${sku}-R`), blue: await createMinimumVariant(h.em(), id, `${sku}-B`) };
  }

  /** A queued request of an anonymous shopper, answered with its address. */
  async function request(shirt: Shirt, variantId: string | null): Promise<string> {
    const email = `dvr-${randomUUID().slice(0, 8)}@example.test`;
    await sql(
      `insert into availability_notifications (id, product_id, variant_id, email, status, requested_at)
       values (gen_random_uuid(), ?, ?, ?, 'queued', now())`,
      [shirt.id, variantId, email],
    );
    return email;
  }

  const statusOf = async (email: string): Promise<{ status: string; told: boolean }> => {
    const [row] = await sql<{ status: string; told: boolean }>(
      `select status, notified_at is not null as told from availability_notifications where email = ?`,
      [email],
    );
    return row!;
  };

  const mailedTo = (): string[] => mailer.sent.map((message) => message.to as string).sort();

  async function deleteVariant(shirt: Shirt, variantId: string): Promise<void> {
    const removed = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/catalog/products/${shirt.id}/variants/${variantId}`,
      cookies: ADMIN,
    });
    expect(removed.statusCode, removed.body).toBe(204);
  }

  /** Deleted without the event `catalog` sends, as when `inventory` was off. */
  const deleteUnheard = (variantId: string) => sql(`delete from product_variants where id = ?`, [variantId]);

  const cleanUp = (shirt: Shirt) => retireDeletedVariants(h.em, ports().catalogProducts, [shirt.id]);

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    channels = await buyerChannelIds(h.em());
  });

  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });

  beforeEach(() => {
    mailer.sent.length = 0;
  });

  describe('a restock of shared stock', () => {
    it('tells whoever waits for a variant the product still has, or for none, and cancels the requests for a deleted one without a message', async () => {
      const shirt = await createShirt();
      const red = await request(shirt, shirt.red);
      const blue = await request(shirt, shirt.blue);
      const any = await request(shirt, null);
      await deleteUnheard(shirt.red);

      expect(await workerWith().dispatchForStockIncrease({ productId: shirt.id, everyVariant: true })).toEqual({ notified: 2 });
      expect(mailedTo()).toEqual([any, blue].sort());
      expect(await statusOf(red)).toEqual({ status: 'cancelled', told: true });
      expect(await statusOf(blue)).toEqual({ status: 'notified', told: true });
      expect(await statusOf(any)).toEqual({ status: 'notified', told: true });
    });

    it('sends nothing to a request the clean-up cancelled after the restock read the variants', async () => {
      const shirt = await createShirt();
      const red = await request(shirt, shirt.red);
      const blue = await request(shirt, shirt.blue);
      const { catalogProducts } = ports();
      const stop = gate();
      const worker = workerWith({
        catalogProducts: replacing(catalogProducts, 'listVariantsByProductIds', async (ids: readonly string[]) => {
          const variants = await catalogProducts.listVariantsByProductIds(ids);
          stop.arrive();
          await stop.wait;
          return variants;
        }),
      });

      const restock = worker.dispatchForStockIncrease({ productId: shirt.id, everyVariant: true });
      await stop.reached;
      await deleteUnheard(shirt.red);
      await cleanUp(shirt);
      expect(await statusOf(red)).toEqual({ status: 'cancelled', told: true });
      stop.open();

      expect(await restock).toEqual({ notified: 1 });
      expect(mailedTo()).toEqual([blue]);
      expect(await statusOf(red)).toEqual({ status: 'cancelled', told: true });
    });

    it('lets a message that is being sent finish, and records its request notified though the clean-up cancelled it meanwhile', async () => {
      const shirt = await createShirt();
      const red = await request(shirt, shirt.red);
      const { templateEmail } = ports();
      const stop = gate();
      const worker = workerWith({
        templateEmail: replacing(templateEmail, 'trySend', async (message: Parameters<TemplateEmailPort['trySend']>[0]) => {
          stop.arrive();
          await stop.wait;
          return templateEmail.trySend(message);
        }),
      });

      const restock = worker.dispatchForStockIncrease({ productId: shirt.id, everyVariant: true });
      await stop.reached;
      await deleteUnheard(shirt.red);
      const cleaning = cleanUp(shirt);
      try {
        // No transaction is open while the mail server answers, so the clean-up waits for nothing:
        // it cancels the request while its message is being sent.
        await vi.waitFor(async () => expect(await statusOf(red)).toEqual({ status: 'cancelled', told: true }), {
          timeout: 5_000,
          interval: 25,
        });
      } finally {
        stop.open();
        // Settled either way, so nothing this case sends reaches the next one.
        await Promise.allSettled([restock, cleaning]);
      }

      // The message did go out, so `notified` wins over the cancellation.
      expect(await restock).toEqual({ notified: 1 });
      expect(mailedTo()).toEqual([red]);
      expect(await statusOf(red)).toEqual({ status: 'notified', told: true });
    });
  });

  describe('the clean-up after a variant is deleted', () => {
    it('cancels the requests for the deleted variant, with stock per variant, and leaves the others queued', async () => {
      const shirt = await createShirt();
      const set = await h.app.inject({
        method: 'PUT',
        url: '/api/v1/admin/inventory/levels',
        cookies: ADMIN,
        payload: { productId: shirt.id, warehouseId: '00000000-0000-4000-8000-00000000d017', variantId: shirt.blue, onHand: 0 },
      });
      expect(set.statusCode, set.body).toBe(200);
      const red = await request(shirt, shirt.red);
      const blue = await request(shirt, shirt.blue);
      const any = await request(shirt, null);

      await deleteVariant(shirt, shirt.red);
      await vi.waitFor(async () => expect(await statusOf(red)).toEqual({ status: 'cancelled', told: true }));
      expect(await statusOf(blue)).toEqual({ status: 'queued', told: false });
      expect(await statusOf(any)).toEqual({ status: 'queued', told: false });
      expect(mailedTo()).toEqual([]);

      const list = await h.app.inject({
        method: 'GET',
        url: `/api/v1/admin/inventory/availability-notifications?productId=${shirt.id}&status=cancelled`,
        cookies: ADMIN,
      });
      expect(list.statusCode, list.body).toBe(200);
      expect((list.json() as { items: Array<{ email: string; status: string }> }).items).toEqual([
        expect.objectContaining({ email: red, status: 'cancelled' }),
      ]);
    });

    it('cancels at start-up what waits for a variant deleted while nobody listened, also of a product without variant stock', async () => {
      const shirt = await createShirt();
      const red = await request(shirt, shirt.red);
      const blue = await request(shirt, shirt.blue);
      await deleteUnheard(shirt.red);

      await retireAllDeletedVariants(h.em, ports().catalogProducts);
      expect(await statusOf(red)).toEqual({ status: 'cancelled', told: true });
      expect(await statusOf(blue)).toEqual({ status: 'queued', told: false });
      expect(mailedTo()).toEqual([]);
    });

    it('keeps the requests of a variant the catalogue still has, through an archive and a restore of its product', async () => {
      const shirt = await createShirt();
      const red = await request(shirt, shirt.red);
      const archived = await h.app.inject({ method: 'POST', url: `/api/v1/admin/catalog/products/${shirt.id}/archive`, cookies: ADMIN });
      expect(archived.statusCode, archived.body).toBe(200);
      await cleanUp(shirt);
      await retireAllDeletedVariants(h.em, ports().catalogProducts);
      const restored = await h.app.inject({ method: 'POST', url: `/api/v1/admin/catalog/products/${shirt.id}/restore`, cookies: ADMIN });
      expect(restored.statusCode, restored.body).toBe(200);
      await cleanUp(shirt);
      expect(await statusOf(red)).toEqual({ status: 'queued', told: false });
    });
  });
});
