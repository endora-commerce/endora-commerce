import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { QUOTE_REQUEST_WEBHOOK_EVENT_TYPES } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { Webhook } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { ageQuoteRequest } from '../../helpers/quote-request-age.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import type { WebhookJobData } from '../../../../packages/modules/webhooks/src/backend/services/webhook-queue.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import { QUOTE_REQUESTS_SETTING_CODES } from '../../../../packages/modules/quote_requests/src/manifest.js';
import {
  CRM_ADMIN,
  CRM_API,
  CRM_CUSTOMER,
  removeCrmAssets,
  restoreDefaultCrmWorkflow,
  seedCrmAdmin,
  seedCrmAsset,
  setCrmSetting,
  submitCrmQuoteRequest,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';

const EXPIRY_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `specs/209-quote-led-crm/` T076 (FR-021, SC-006, D-4) — a quote's opportunity holds a note, an
 * internal message and an attachment named `source-inquiry.pdf` (the customer's original
 * inquiry, the "source file"). None of the three — text, file name or file id — reaches anything
 * the customer or a customer-facing integration receives:
 *
 * - the storefront quote routes (detail, with its customer events projection, and list);
 * - the customer quote e-mails, as rendered and handed to the mailer (the share, the revision
 *   notice, the PDF sent to the customer — its body and its attachments);
 * - the data the quote PDF is built from (the document render port's input, for both the
 *   download and the send);
 * - the `rfq.*` webhook payloads (what the delivery bridge would post).
 *
 * The quote module has no export of quotes (no CSV or data export route), so there is none to
 * check. The CRM's own routes are refused without `crm:read`, and no quote-side reply carries a
 * link to the file.
 *
 * Every surface is produced **after** the CRM content exists, and each is checked non-empty
 * first: a surface that carried nothing would pass vacuously.
 */
describe('quote-led privacy — CRM content never reaches the customer (FR-021, SC-006)', () => {
  let h: BackendServerHandle;
  const mailer = new InMemoryMailer();
  const jobs: WebhookJobData[] = [];
  const rendered: unknown[] = [];
  let restoreQueue: (() => void) | undefined;
  let quoteDesk: { cookies: Record<string, string>; adminUserId: string; undo: () => void };
  const assets: string[] = [];
  /** The secrets, unique to this run so nothing else in the database can match them. */
  const mark = randomUUID().slice(0, 8);
  const NOTE = `Private note ${mark}: margin floor 12 percent`;
  const MESSAGE = `Internal message ${mark}: call the buyer before Friday`;
  const FILE_NAME = 'source-inquiry.pdf';
  let assetId: string;
  let customerEmail: string;
  let shared: { quoteRequestId: string; opportunityId: string };
  let expiring: { quoteRequestId: string; opportunityId: string };

  const sql = <T>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;
  /** What a check reads: bytes are not text, everything else is. */
  const text = (value: unknown): string =>
    JSON.stringify(value, (_key, inner: unknown) =>
      inner instanceof Uint8Array || (inner && typeof inner === 'object' && (inner as { type?: string }).type === 'Buffer')
        ? '[bytes]'
        : inner,
    );
  function expectNoCrmContent(surface: string, value: unknown): void {
    const body = text(value);
    expect(body.length, `${surface} is empty, so it proves nothing`).toBeGreaterThan(2);
    for (const secret of [NOTE, MESSAGE, mark, FILE_NAME, 'source-inquiry', assetId]) {
      expect(body.includes(secret), `${surface} carries "${secret}"`).toBe(false);
    }
  }

  async function opportunityOf(quoteRequestId: string): Promise<string> {
    const [row] = await sql<{ opportunity_id: string }>(
      `select "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ? and "state" = 'created'`,
      [quoteRequestId],
    );
    expect(row, `quote ${quoteRequestId} was paired`).toBeDefined();
    return row!.opportunity_id;
  }
  async function adminVersion(id: string): Promise<number> {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/quote-requests/${id}`, cookies: CRM_ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { version: number } }).data.version;
  }
  /** The note, the message and the source file, on the quote's opportunity, as an operator adds them. */
  async function addCrmContent(opportunityId: string): Promise<void> {
    for (const [kind, body] of [
      ['note', NOTE],
      ['message', MESSAGE],
    ] as const) {
      const res = await h.app.inject({
        method: 'POST',
        url: `${CRM_API}/opportunities/${opportunityId}/comments`,
        cookies: CRM_ADMIN,
        payload: { kind, body },
      });
      expect(res.statusCode, res.body).toBe(201);
    }
    const attached = await h.app.inject({
      method: 'POST',
      url: `${CRM_API}/opportunities/${opportunityId}/attachments`,
      cookies: CRM_ADMIN,
      payload: { assetId },
    });
    expect(attached.statusCode, attached.body).toBe(201);
  }
  const deliverNotifications = () =>
    withSystemScope('crm-privacy test', () =>
      (
        h.container.resolve('quoteRequests') as { handle(): { deliveryService: { deliverInScope(now?: Date): Promise<unknown> } } }
      )
        .handle()
        .deliveryService.deliverInScope(),
    );
  const recipients = (to: unknown): string[] => (Array.isArray(to) ? (to as string[]) : [String(to)]).map((r) => r.toLowerCase());

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    await restoreDefaultCrmWorkflow(h.em());
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    await (h.container.resolve('crmQuoteLedSeedService') as { ensureSeeded(): Promise<string> }).ensureSeeded();
    await h.settings.adminService.setValueForAllChannels(QUOTE_REQUESTS_SETTING_CODES.EXPIRY_DAYS, EXPIRY_DAYS, null, {
      actorAdminUserId: null,
    });
    quoteDesk = await seedCrmAdmin(h.em(), 'privacy-quote-desk', ['rfqs:handle', 'price_lists:read']);
    const asset = await seedCrmAsset(h.em(), { filename: FILE_NAME });
    assetId = asset.id;
    assets.push(asset.id);
    customerEmail = (
      await sql<{ email: string }>(`select "email" from "customer_accounts" where "id" = ?`, [TEST_CUSTOMER_ID])
    )[0]!.email.toLowerCase();

    // A receiver of every offered quote event: what the bridge would post is observed, nothing sent.
    const em = h.em();
    em.create(Webhook, {
      name: `Privacy 209 ${randomUUID().slice(0, 8)}`,
      url: `https://example.invalid/${randomUUID()}`,
      secret: 'shhh',
      eventTypes: [...QUOTE_REQUEST_WEBHOOK_EVENT_TYPES],
      status: 'active',
      organizationId: null,
    });
    await em.flush();
    const queue = (h.container.cradle as unknown as { webhookQueue: { add: (...args: unknown[]) => Promise<unknown> } })
      .webhookQueue;
    const original = queue.add;
    queue.add = async (_name: unknown, data: unknown) => {
      jobs.push(data as WebhookJobData);
      return undefined;
    };
    restoreQueue = () => {
      queue.add = original;
    };
    // The PDF's data, as the quote module hands it to the renderer (download and send alike).
    const renderPort = h.container.resolve('documentRenderPort') as { render: (input: { data: unknown }) => Promise<unknown> };
    const render = renderPort.render.bind(renderPort);
    vi.spyOn(renderPort, 'render').mockImplementation(async (input: { data: unknown; documentType?: unknown }) => {
      rendered.push(input.data);
      return render(input);
    });

    // An operator's quote, paired; the CRM content is added before it is shared, revised and sent.
    const draftId = await whenCrmEventSettled(h, 'rfq.created_by_admin.v1', () => true, async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/quote-requests',
        cookies: CRM_ADMIN,
        payload: {
          organizationId: TEST_ORGANIZATION_ID,
          customerAccountId: TEST_CUSTOMER_ID,
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: 10 }],
        },
      });
      expect(res.statusCode, res.body).toBe(201);
      return (res.json() as { data: { id: string } }).data.id;
    });
    shared = { quoteRequestId: draftId, opportunityId: await opportunityOf(draftId) };
    // A customer's request, paired, which is left to expire.
    const submitted = await whenCrmEventSettled(h, 'rfq.created.v1', () => true, () => submitCrmQuoteRequest(h));
    expiring = { quoteRequestId: submitted.id, opportunityId: await opportunityOf(submitted.id) };

    await addCrmContent(shared.opportunityId);
    await addCrmContent(expiring.opportunityId);
  });

  afterAll(async () => {
    restoreQueue?.();
    vi.restoreAllMocks();
    quoteDesk.undo();
    await h.settings.adminService.setValueForAllChannels(QUOTE_REQUESTS_SETTING_CODES.EXPIRY_DAYS, 0, null, {
      actorAdminUserId: null,
    });
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await restoreDefaultCrmWorkflow(h.em());
    await removeCrmAssets(h.em(), assets);
    await teardownBackendServer(h);
  });

  it('the CRM holds the note, the message and the source file — the positive control', async () => {
    for (const { opportunityId } of [shared, expiring]) {
      for (const [kind, body] of [
        ['note', NOTE],
        ['message', MESSAGE],
      ] as const) {
        const res = await h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities/${opportunityId}/comments?kind=${kind}`, cookies: CRM_ADMIN });
        expect(res.statusCode, res.body).toBe(200);
        expect(res.body).toContain(body);
      }
      const files = await h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities/${opportunityId}/attachments`, cookies: CRM_ADMIN });
      expect(files.statusCode, files.body).toBe(200);
      expect(files.body).toContain(FILE_NAME);
      expect(files.body).toContain(assetId);
    }
  });

  it('the customer e-mails — share, revision, the PDF sent — carry none of it', async () => {
    const from = mailer.sent.length;
    const share = await h.app.inject({ method: 'POST', url: `/api/v1/admin/quote-requests/${shared.quoteRequestId}/share`, cookies: CRM_ADMIN });
    expect(share.statusCode, share.body).toBe(200);
    const revised = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/quote-requests/${shared.quoteRequestId}`,
      cookies: CRM_ADMIN,
      headers: { 'if-match': `"${await adminVersion(shared.quoteRequestId)}"` },
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 7, agreedUnitPrice: 11 }] },
    });
    expect(revised.statusCode, revised.body).toBe(200);
    await deliverNotifications();
    const sent = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/quote-requests/${shared.quoteRequestId}/pdf/send`,
      cookies: CRM_ADMIN,
      payload: { recipients: ['buyer@privacy.example'] },
    });
    expect(sent.statusCode, sent.body).toBe(200);

    const toCustomer = mailer.sent
      .slice(from)
      .filter((message) => recipients(message.to).some((to) => to === customerEmail || to === 'buyer@privacy.example'));
    // At least the PDF and one notice: a check over no mail proves nothing.
    expect(toCustomer.length, 'no customer e-mail was sent').toBeGreaterThanOrEqual(2);
    expect(toCustomer.some((message) => recipients(message.to).includes('buyer@privacy.example'))).toBe(true);
    for (const message of toCustomer) expectNoCrmContent(`e-mail "${message.subject}" to ${String(message.to)}`, message);
  });

  it('the data the quote PDF is built from carries none of it (download and send)', async () => {
    const download = await h.app.inject({ method: 'GET', url: `/api/v1/admin/quote-requests/${shared.quoteRequestId}/pdf`, cookies: CRM_ADMIN });
    expect(download.statusCode, download.body).toBe(200);
    expect(rendered.length, 'the renderer was never asked').toBeGreaterThanOrEqual(2);
    for (const [index, data] of rendered.entries()) expectNoCrmContent(`PDF data #${index}`, data);
  });

  it('the storefront quote routes — detail with its events, and the list — carry none of it', async () => {
    for (const { quoteRequestId } of [shared, expiring]) {
      const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${quoteRequestId}`, cookies: CRM_CUSTOMER });
      expect(detail.statusCode, detail.body).toBe(200);
      const events = (detail.json() as { data: { events?: unknown[] } }).data.events;
      expect(events?.length ?? 0, 'the customer events projection is empty').toBeGreaterThan(0);
      expectNoCrmContent(`storefront quote ${quoteRequestId}`, detail.json());
    }
    const list = await h.app.inject({ method: 'GET', url: '/api/v1/quote-requests', cookies: CRM_CUSTOMER });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.body).toContain(shared.quoteRequestId);
    expectNoCrmContent('storefront quote list', list.json());
  });

  it('the rfq.* webhook payloads carry none of it — created, and an expiry after the content was added', async () => {
    // The customer's request expires (the sweep, as the scheduler runs it).
    await ageQuoteRequest(h.em(), expiring.quoteRequestId, new Date(Date.now() - (EXPIRY_DAYS + 1) * DAY_MS));
    await withSystemScope('crm-privacy test: expiry', () =>
      (
        h.container.cradle as unknown as {
          quoteRequests: { handle(): { expiryWorker: { sweep(now?: Date): Promise<unknown> } } };
        }
      ).quoteRequests
        .handle()
        .expiryWorker.sweep(),
    );
    await vi.waitFor(() => expect(jobs.map((job) => job.eventType)).toContain('rfq.expired.v1'), { timeout: 10_000, interval: 50 });
    const rfqJobs = jobs.filter((job) => job.eventType.startsWith('rfq.'));
    expect(rfqJobs.map((job) => job.eventType)).toEqual(expect.arrayContaining(['rfq.created.v1', 'rfq.expired.v1']));
    for (const job of rfqJobs) expectNoCrmContent(`webhook ${job.eventType}`, job.payload);
  });

  it('the CRM routes refuse an operator without crm:read; no quote-side reply links the file', async () => {
    for (const path of [
      `/opportunities/${shared.opportunityId}/attachments`,
      `/opportunities/${shared.opportunityId}/comments?kind=note`,
      `/opportunities/${shared.opportunityId}/comments?kind=message`,
    ]) {
      const refused = await h.app.inject({ method: 'GET', url: `${CRM_API}${path}`, cookies: quoteDesk.cookies });
      expect(refused.statusCode, `${path}: ${refused.body}`).toBe(403);
      // A customer is not an administrator at all.
      const customer = await h.app.inject({ method: 'GET', url: `${CRM_API}${path}`, cookies: CRM_CUSTOMER });
      expect([401, 403], `${path} as a customer: ${customer.body}`).toContain(customer.statusCode);
    }
    // The file itself is the library's, which the quote desk cannot read either.
    const library = await h.app.inject({ method: 'GET', url: `/api/v1/admin/assets/${assetId}`, cookies: quoteDesk.cookies });
    expect(library.statusCode, library.body).toBe(403);
    // The quote's own replies, admin and customer, name no file of the CRM.
    const admin = await h.app.inject({ method: 'GET', url: `/api/v1/admin/quote-requests/${shared.quoteRequestId}`, cookies: quoteDesk.cookies });
    expect(admin.statusCode, admin.body).toBe(200);
    expectNoCrmContent('admin quote detail', admin.json());
  });
});
