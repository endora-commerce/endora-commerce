import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TransactionalEmailSendInput, TransactionalEmailSender } from '@endora-commerce/contracts';
import { buildServer, composeApp, type ComposeAppOptions } from '@endora-commerce/platform/composition';
import { enterSystemScope, SalesChannel } from '@endora-commerce/platform/kernel';
import type { EventBus } from '@endora-commerce/platform/events';
import type { EntityManager } from '@mikro-orm/postgresql';
import { MODULES } from '../../../src/composition.generated.js';
import { closeOrm, initOrm } from '../../../src/db/index.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { deploymentRoot } from '../../../src/overlay/overlay-roots.js';
import { insertOrderRow } from '../../helpers/order-rows.js';
import { systemDefaultSalesChannel } from '../../helpers/sales-channel-fixtures.js';
import { EmailDelivery } from '../../helpers/package-entities.js';
import { TEST_CUSTOMER_EMPTY_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer } from '../../helpers/test-server.js';

/**
 * The payment and shipment e-mails on the composition a generated instance runs (issue #3109).
 *
 * `endora new instance` contributes nothing to `composeApp`, and
 * this repository's `src/composition.ts` was the only one that handed the two modules a sender. The first case
 * therefore composes without `contribute`. The second contributes a sender of its own, as a deployment that
 * repaired this for itself does, and must send each e-mail once.
 */
const SESSION_SECRET = 'instance-payment-shipment-emails-secret';
const originalEnv = { BACKEND_ROLE: process.env['BACKEND_ROLE'], SESSION_COOKIE_SECRET: process.env['SESSION_COOKIE_SECRET'] };

async function onInstance(
  contribute: ComposeAppOptions['contribute'],
  run: (use: { em: () => EntityManager; events: EventBus; settingsCache: { invalidate(code: string): Promise<void> } }) => Promise<void>,
): Promise<void> {
  const composition = await composeApp({
    deploymentRoot: deploymentRoot(),
    composition: { modules: MODULES, manifests: REGISTERED_MANIFESTS, orm: { open: initOrm, close: closeOrm } },
    ...(contribute ? { contribute } : {}),
  });
  const app = await buildServer({
    sessionCookieSecret: SESSION_SECRET,
    openApi: { title: 'instance', version: '0.0.0', serverUrl: 'http://localhost:3001' },
    modules: composition.modules,
    errorEnvelope: composition.errorEnvelope,
    apiInterceptors: composition.apiInterceptors,
  });
  try {
    await enterSystemScope('instance-payment-shipment-emails test', () =>
      run({
        em: composition.container.resolve<() => EntityManager>('emFactory'),
        events: composition.container.resolve<EventBus>('eventBus'),
        settingsCache: composition.container.resolve<{ invalidate(code: string): Promise<void> }>('settingsCache'),
      }),
    );
  } finally {
    registryCache.stopFallbackRefresh();
    await app.close();
    await composition.dispose();
  }
}

/** A paid order on a Polish channel, and the two events its payment and its shipment announce. */
async function payAndShip(em: EntityManager, events: EventBus): Promise<string> {
  const channel = await systemDefaultSalesChannel(em);
  channel.defaultLanguage = 'pl-PL';
  await em.flush();
  const orderId = await insertOrderRow(em, {
    organization_id: TEST_ORGANIZATION_ID,
    placed_by_customer_account_id: TEST_CUSTOMER_EMPTY_ID,
    sales_channel_id: channel.id,
    payment_status: 'paid',
    // An order with nothing to pay gets no payment e-mail (#3575).
    total: '123.00',
  });
  const base = { eventId: randomUUID(), occurredAt: new Date().toISOString(), orderId };
  events.emit('payment.received.v1' as never, { ...base, paymentId: randomUUID() } as never);
  events.emit('shipment.created.v1' as never, { ...base, shipmentId: randomUUID(), status: 'pending' } as never);
  return orderId;
}

const deliveriesOf = async (em: EntityManager, orderId: string) =>
  (await em.fork().find(EmailDelivery, { context: { orderId } })).sort((a, b) => a.kind.localeCompare(b.kind));

describe('the payment and shipment e-mails of an instance', () => {
  let channelLanguage: string;
  let paidEarlier: string;

  beforeAll(async () => {
    const fixtures = await setupBackendServer();
    const channel = await systemDefaultSalesChannel(fixtures.em());
    channelLanguage = channel.defaultLanguage;
    paidEarlier = await insertOrderRow(fixtures.em(), {
      organization_id: TEST_ORGANIZATION_ID,
      placed_by_customer_account_id: TEST_CUSTOMER_EMPTY_ID,
      sales_channel_id: channel.id,
      payment_status: 'paid',
    });
    await teardownBackendServer(fixtures);
    process.env['BACKEND_ROLE'] = 'api';
    process.env['SESSION_COOKIE_SECRET'] = SESSION_SECRET;
  });

  afterAll(async () => {
    const orm = await initOrm();
    await orm.em.fork().nativeUpdate(SalesChannel, { systemDefault: true }, { defaultLanguage: channelLanguage });
    await closeOrm();
    registryCache.__setEnabledForTesting(REGISTERED_MANIFESTS.map((e) => e.manifest.id));
    for (const [name, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('sends each once, in the order channel’s language, with nothing contributed', async () => {
    await onInstance(undefined, async ({ em, events }) => {
      const orderId = await payAndShip(em(), events);
      await expect.poll(async () => (await deliveriesOf(em(), orderId)).length, { timeout: 10_000 }).toBe(2);
      const [payment, shipment] = await deliveriesOf(em(), orderId);
      expect(payment).toMatchObject({ kind: 'payment_status_changed', subject: expect.stringContaining('Aktualizacja płatności') });
      expect(shipment).toMatchObject({ kind: 'shipment_created', subject: expect.stringContaining('Przygotowano przesyłkę') });
      expect(payment!.salesChannelId).toBe(shipment!.salesChannelId);
      // An order paid before this instance started gets nothing: an e-mail follows the event, not the order.
      expect(await deliveriesOf(em(), paidEarlier)).toEqual([]);
    });
  });

  it('sends the shop its copies of both, to the addresses of each setting (#3121)', async () => {
    await onInstance(undefined, async ({ em, events, settingsCache }) => {
      const setRecipients = async (code: string, value: string[] | null) => {
        await em().execute(`update "settings" set "global_value" = ?::jsonb where "code" = ?`, [value && JSON.stringify(value), code]);
        await settingsCache.invalidate(code);
      };
      await setRecipients('payments.status_email_recipients', ['accounts@shop.example']);
      await setRecipients('shipments.created_email_recipients', ['warehouse@shop.example']);
      try {
        const orderId = await payAndShip(em(), events);
        await expect.poll(async () => (await deliveriesOf(em(), orderId)).length, { timeout: 10_000 }).toBe(4);
        const copies = (await deliveriesOf(em(), orderId)).filter((each) => each.recipient.endsWith('@shop.example'));
        expect(copies.map((each) => [each.kind, each.recipient, each.subject?.split(' ')[0]])).toEqual([
          ['payment_status_changed', 'accounts@shop.example', 'Aktualizacja'],
          ['shipment_created', 'warehouse@shop.example', 'Przygotowano'],
        ]);
      } finally {
        await setRecipients('payments.status_email_recipients', null);
        await setRecipients('shipments.created_email_recipients', null);
      }
    });
  });

  it('leaves both to the sender a deployment contributes', async () => {
    const sent: TransactionalEmailSendInput[] = [];
    const own: TransactionalEmailSender = {
      send: async (input) => {
        sent.push(input);
        return { status: 'sent' };
      },
    };
    await onInstance(
      ({ composed }) => composed.contribute({ paymentEmailSender: () => own, shipmentEmailSender: () => own }),
      async ({ em, events }) => {
        const orderId = await payAndShip(em(), events);
        await expect.poll(() => sent.length, { timeout: 10_000 }).toBe(2);
        expect(sent.map((each) => each.code).sort()).toEqual(['payment_status_changed', 'shipment_created']);
        expect(await deliveriesOf(em(), orderId)).toEqual([]);
        const status = sent.find((each) => each.code === 'payment_status_changed')!.variables['payment'];
        expect(status).toMatchObject({ statusLabel: 'opłacone' });
      },
    );
  });
});
