import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';

/** The module's own `RfqService`, whose `serializeFull` builds every admin write's answer. */
interface RfqServiceInternals {
  serializeFull(...args: unknown[]): Promise<unknown>;
}

/**
 * Issue #2390 — an operator's quote request write answers an error only when
 * nothing was committed. The answer is built inside the write's Command, so a
 * failure to build it rolls the write back: the client's error is true, and a
 * create retried after it makes one quote request, not two. Once the write
 * commits it answers success, with the full view of what it committed.
 *
 * The failure is `serializeFull` throwing once, on the module's composed
 * service. The same rule, write by write, with the audit state of each Command
 * unchanged, is held service-free in
 * `packages/modules/quote_requests/src/backend/services/rfq-admin-service-answer-in-write.test.ts`.
 */
describe('an admin quote request write answers an error only when nothing was committed (#2390)', () => {
  let h: BackendServerHandle;

  const rfqService = (): RfqServiceInternals =>
    (h.container.resolve('quoteRequests') as { handle(): { rfqService: RfqServiceInternals } }).handle().rfqService;

  const scalar = async (sql: string, params: unknown[]): Promise<number> =>
    Number((await h.em().fork().execute<Array<{ n: string }>>(sql, params))[0]!.n);
  const quotesNoted = (marker: string) =>
    scalar(`select count(*) as "n" from "quote_requests" where "header_note" = ?`, [marker]);
  const auditsOf = (id: string, action: string) =>
    scalar(`select count(*) as "n" from "audit_log_entries" where "object_id" = ? and "action" = ?`, [id, action]);
  const eventsOf = (id: string, type: string) =>
    scalar(`select count(*) as "n" from "quote_request_events" where "quote_request_id" = ? and "event_type" = ?`, [id, type]);
  const recordsOf = (id: string) =>
    scalar(`select count(*) as "n" from "quote_request_notifications" where "quote_request_id" = ?`, [id]);
  const sharedRow = async (id: string) =>
    (
      await h
        .em()
        .fork()
        .execute<Array<{ shared_with_customer: boolean; version: number }>>(
          `select "shared_with_customer", "version" from "quote_requests" where "id" = ?`,
          [id],
        )
    )[0]!;

  const create = (marker: string) =>
    h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: {
        organizationId: TEST_ORGANIZATION_ID,
        customerAccountId: TEST_CUSTOMER_ID,
        headerNote: marker,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: 12.5 }],
      },
    });

  /** The admin detail, without the Organization and customer names only the detail read adds. */
  async function detail(id: string): Promise<Record<string, unknown>> {
    const res = await h.app.inject({ method: 'GET', url: `${QR}/${id}`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    const { organization: _organization, customer: _customer, ...rest } = (res.json() as { data: Record<string, unknown> }).data;
    return rest;
  }

  /** `serializeFull` fails once, on the next write's answer. */
  function failNextAnswer(): void {
    vi.spyOn(rfqService(), 'serializeFull').mockRejectedValueOnce(new Error('#2390: the answer could not be built'));
  }

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 120_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('create: an answer that could not be built leaves no quote request, so a retry makes exactly one', async () => {
    const marker = `#2390 create ${randomUUID()}`;
    failNextAnswer();
    const failed = await create(marker);
    expect(failed.statusCode, failed.body).toBe(500);
    expect(await quotesNoted(marker)).toBe(0);

    const retried = await create(marker);
    expect(retried.statusCode, retried.body).toBe(201);
    const data = (retried.json() as { data: { id: string; version: number } }).data;
    expect(await quotesNoted(marker)).toBe(1);
    expect(await auditsOf(data.id, 'quote_request.create_on_behalf')).toBe(1);
    // The answer is the full view of what was committed, and its ETag the committed version.
    expect(retried.headers['etag']).toBe(`"${data.version}"`);
    expect(data).toEqual(await detail(data.id));
  });

  it('share: an answer that could not be built leaves the quote unshared and nobody told; the retry shares it once', async () => {
    const created = await create(`#2390 share ${randomUUID()}`);
    expect(created.statusCode, created.body).toBe(201);
    const quote = (created.json() as { data: { id: string; version: number } }).data;
    const share = () =>
      h.app.inject({ method: 'POST', url: `${QR}/${quote.id}/share`, cookies: ADMIN, headers: { 'if-match': `"${quote.version}"` } });

    failNextAnswer();
    const failed = await share();
    expect(failed.statusCode, failed.body).toBe(500);
    expect(await sharedRow(quote.id)).toEqual({ shared_with_customer: false, version: quote.version });
    expect(await eventsOf(quote.id, 'shared')).toBe(0);
    expect(await recordsOf(quote.id)).toBe(0);
    expect(await auditsOf(quote.id, 'quote_request.share')).toBe(0);

    const retried = await share();
    expect(retried.statusCode, retried.body).toBe(200);
    const data = (retried.json() as { data: Record<string, unknown> }).data;
    expect(data).toMatchObject({ sharedWithCustomer: true, version: quote.version + 1 });
    expect(retried.headers['etag']).toBe(`"${quote.version + 1}"`);
    expect(await eventsOf(quote.id, 'shared')).toBe(1);
    expect(await auditsOf(quote.id, 'quote_request.share')).toBe(1);
    expect(data).toEqual(await detail(quote.id));
  });

  it('modify: an answer that could not be built leaves the quote as it was; the answer of the retry is what was committed', async () => {
    const created = await create(`#2390 modify ${randomUUID()}`);
    expect(created.statusCode, created.body).toBe(201);
    const quote = (created.json() as { data: { id: string; version: number; items: Array<{ id: string }> } }).data;
    const modify = () =>
      h.app.inject({
        method: 'PATCH',
        url: `${QR}/${quote.id}`,
        cookies: ADMIN,
        headers: { 'if-match': `"${quote.version}"` },
        payload: { items: [{ id: quote.items[0]!.id, productId: SEED_PRODUCT_101_ID, quantity: 7, agreedUnitPrice: 11 }] },
      });

    failNextAnswer();
    const failed = await modify();
    expect(failed.statusCode, failed.body).toBe(500);
    expect((await sharedRow(quote.id)).version).toBe(quote.version);
    expect(await auditsOf(quote.id, 'quote_request.modify')).toBe(0);

    const retried = await modify();
    expect(retried.statusCode, retried.body).toBe(200);
    const data = (retried.json() as { data: Record<string, unknown> }).data;
    expect(data).toMatchObject({ version: quote.version + 1, items: [expect.objectContaining({ quantity: 7, agreedUnitPrice: 11 })] });
    // The revision the write recorded is read inside it: the comparison is the committed one.
    expect(data).toEqual(await detail(quote.id));
  });
});
