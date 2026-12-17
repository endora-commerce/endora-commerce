import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  QUOTE_REQUEST_WEBHOOK_EVENTS,
  type EmailMailerPort,
  type EmailMailerSendInput,
  type EmailMailerSendOutcome,
} from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { shareQuoteRequestForTest } from '../../helpers/quote-request-share.js';
import {
  captureWebhookJobs,
  clearWebhookSubscriptions,
  offeredWebhookEventTypes,
  storeWebhookSubscription,
  whenEventDelivered,
  type WebhookJobCapture,
} from '../../helpers/webhook-deliveries.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const QR = '/api/v1/admin/quote-requests';

class RecordingMailer implements EmailMailerPort {
  readonly handed: EmailMailerSendInput[] = [];
  async send(input: EmailMailerSendInput): Promise<EmailMailerSendOutcome> {
    this.handed.push(input);
    return { status: 'sent' };
  }
}

/**
 * `specs/213-quote-base-document/` block A review — B's stored `created` event names its base
 * (`baseRfqId`, data-model §3), and `rfq.created_by_admin.v1` carries `baseQuoteRequestId` (FR-042).
 * Neither may travel further: no webhook delivery and no customer notification — record, e-mail,
 * notification centre entry or storefront feed — names A, by id or by number. A is left unshared, so
 * its customer may not open it, and B is shared, so its customer is told about B.
 *
 * Controls, so that a search finding nothing means something: the stored `created` payload and the
 * dispatched in-process event do carry A's id; a customer's own submission is delivered to the
 * subscription (the capture works); and B's customer is told about B (the notifications exist).
 */
describe('the base of a derived quote travels to no webhook and no customer notification', () => {
  let h: BackendServerHandle;
  let capture: WebhookJobCapture;
  const mailer = new RecordingMailer();

  const sql = <T = unknown>(statement: string, params: unknown[] = []): Promise<T> =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    capture = captureWebhookJobs(h);
    // Every event this instance offers to webhooks, platform-wide.
    await storeWebhookSubscription(
      h,
      (await offeredWebhookEventTypes(h)).map((descriptor) => descriptor.eventType),
    );
  }, 120_000);
  afterAll(async () => {
    capture?.restore();
    if (h) await clearWebhookSubscriptions(h);
    await teardownBackendServer(h);
  });

  it('no webhook job, notification record, e-mail, centre entry or feed names the base', async () => {
    const createdA = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: {
        organizationId: TEST_ORGANIZATION_ID,
        customerAccountId: TEST_CUSTOMER_ID,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 4, agreedUnitPrice: 12.5 }],
      },
    });
    expect(createdA.statusCode, createdA.body).toBe(201);
    const { id: baseId } = (createdA.json() as { data: { id: string } }).data;
    // A number no other text can contain by chance: a bare sequence number would match any digit.
    const a = { id: baseId, businessId: 'S213-BASE-NUMBER' };
    await sql(`update "quote_requests" set "business_id" = ? where "id" = ?`, [a.businessId, a.id]);
    const [baseLine] = await sql<Array<{ id: string }>>(`select "id" from "quote_request_items" where "quote_request_id" = ?`, [a.id]);

    // The in-process event of B's creation carries the base: the control that the id exists to leak.
    const dispatched: Array<Record<string, unknown>> = [];
    const off = h.eventBus.on('rfq.created_by_admin.v1' as never, (payload: unknown) => {
      dispatched.push(payload as Record<string, unknown>);
    });
    let b: { id: string; businessId: string };
    try {
      const createdB = await h.app.inject({
        method: 'POST',
        url: QR,
        cookies: ADMIN,
        payload: {
          organizationId: TEST_ORGANIZATION_ID,
          customerAccountId: TEST_CUSTOMER_ID,
          baseQuoteRequestId: a.id,
          baseQuoteOnShare: 'keep_open',
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: 12.5, baseLineId: baseLine!.id }],
        },
      });
      expect(createdB.statusCode, createdB.body).toBe(201);
      b = (createdB.json() as { data: { id: string; businessId: string } }).data;
    } finally {
      off();
    }
    expect(dispatched.find((event) => event['rfqId'] === b.id)).toMatchObject({ baseQuoteRequestId: a.id });
    const [stored] = await sql<Array<{ payload: Record<string, unknown> }>>(
      `select "payload" from "quote_request_events" where "quote_request_id" = ? and "event_type" = 'created'`,
      [b.id],
    );
    expect(stored!.payload).toEqual({ type: 'created', baseRfqId: a.id });

    // B is shared: its customer is told (`prepared`); A stays unshared.
    await shareQuoteRequestForTest(h.app, b.id);
    const delivery = (h.container.resolve('quoteRequests') as { handle(): { deliveryService: { deliverInScope(): Promise<unknown> } } }).handle()
      .deliveryService;
    await withSystemScope('213: deliver the derived quote’s notifications', () => delivery.deliverInScope());

    // Control: the subscription does receive what this module offers — a customer's own submission.
    await whenEventDelivered(h, QUOTE_REQUEST_WEBHOOK_EVENTS.CREATED, () => true, async () => {
      const submitted = await h.app.inject({
        method: 'POST',
        url: '/api/v1/quote-requests',
        cookies: CUSTOMER,
        payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }] },
      });
      expect(submitted.statusCode, submitted.body).toBe(201);
    });
    expect(capture.jobs.some((job) => job.eventType === QUOTE_REQUEST_WEBHOOK_EVENTS.CREATED)).toBe(true);

    const names = (text: string) => text.includes(a.id) || text.includes(a.businessId);

    // Webhooks: no job of any kind names A.
    expect(capture.jobs.filter((job) => names(JSON.stringify(job)))).toEqual([]);

    // Customer notifications: B's records exist, and none of them, nor anything they produced, names A.
    const records = await sql<Array<Record<string, unknown>>>(`select * from "quote_request_notifications" where "quote_request_id" = ?`, [b.id]);
    expect(records.some((record) => String(record['channel']).startsWith('customer_'))).toBe(true);
    expect(records.filter((record) => names(JSON.stringify(record)))).toEqual([]);
    const centre = await sql<Array<Record<string, unknown>>>(
      `select * from "customer_notifications" where "source_module" = 'quote_requests' and "subject_id" = ?`,
      [b.id],
    );
    expect(centre.length).toBeGreaterThan(0);
    expect(centre.filter((entry) => names(JSON.stringify(entry)))).toEqual([]);
    expect(await sql(`select "id" from "customer_notifications" where "subject_id" = ?`, [a.id])).toEqual([]);
    const mail = mailer.handed.filter((message) => (message.meta as Record<string, unknown> | undefined)?.['quoteRequestId'] === b.id);
    expect(mail.length).toBeGreaterThan(0);
    expect(mailer.handed.filter((message) => names(JSON.stringify(message)))).toEqual([]);

    // What B's customer reads: the feed and B's detail, its history included, name B, never A.
    for (const url of ['/api/v1/storefront/notifications', `/api/v1/quote-requests/${b.id}`]) {
      const res = await h.app.inject({ method: 'GET', url, cookies: CUSTOMER });
      expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
      expect(names(res.body), url).toBe(false);
    }
    const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${b.id}`, cookies: CUSTOMER });
    expect(detail.body).toContain(b.businessId);
  });
});
