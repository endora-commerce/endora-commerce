import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, type QuoteRequestCommandPort } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { makeAddress, makeOrganization } from '../related_payers/fixtures.js';

const ADMIN = { b2b_session: 'stub-admin-session' };

/**
 * `specs/199-quote-request-parties/` T023 (FR-016, PQ-2 = B, US1-29) — `quoteRequestCommandPort.create`
 * takes an optional payer, validated as the route validates it. Unlike the route, a branch with
 * several payer links and no payer named gets a draft with an empty payer, not a refusal; the
 * share is then refused `RFQ_PAYER_REQUIRED` until a payer is picked.
 *
 * The pick here is a column write: `change_parties` is Phase 7 (T028).
 */
describe('quoteRequestCommandPort.create — the payer (FR-016)', () => {
  let h: BackendServerHandle;
  let port: QuoteRequestCommandPort;
  let channelId: string;
  const ids = { head: '', branch: '', account: '', payers: [] as string[] };

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const inWorker = <T>(fn: () => Promise<T>) => withSystemScope('test: an integration worker creates a quote', fn);
  const create = (payerOrganizationId?: string) =>
    inWorker(() =>
      port.create(
        {
          organizationId: ids.branch,
          customerAccountId: ids.account,
          salesChannelId: channelId,
          ...(payerOrganizationId === undefined ? {} : { payerOrganizationId }),
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
        },
        { source: 'erp-199' },
      ),
    );
  const payerOf = async (id: string) =>
    (await sql<{ payer_organization_id: string | null }>(`select "payer_organization_id" from "quote_requests" where "id" = ?`, [id]))[0]!
      .payer_organization_id;

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<QuoteRequestCommandPort>('quoteRequestCommandPort');
    ids.head = await makeOrganization(h.em(), '199 port head');
    ids.branch = await makeOrganization(h.em(), '199 port branch');
    await withSystemScope('199 port: the branch below its head office', () =>
      sql(`update "organizations" set "parent_id" = ?, "path" = ? where "id" = ?`, [ids.head, `/${ids.head}/${ids.branch}/`, ids.branch]),
    );
    const em = h.em();
    const account = em.create(CustomerAccount, {
      organizationId: ids.branch,
      email: `199-port-${randomUUID().slice(0, 8)}@command-port.example`,
      passwordHash: 'x',
      firstName: '199',
      lastName: 'port',
    });
    await em.persist(account).flush();
    ids.account = account.id;
    channelId = (
      await sql<{ sales_channel_id: string }>(
        `select sco."sales_channel_id" from "sales_channel_organizations" sco join "sales_channels" sc on sc."id" = sco."sales_channel_id"
          where sco."organization_id" = ? and sc."system_default" = true`,
        [ids.branch],
      )
    )[0]!.sales_channel_id;

    const setting = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/related_payers.enabled/value',
      cookies: ADMIN,
      payload: { scope: 'all', value: true },
    });
    expect(setting.statusCode, setting.body).toBe(200);
    for (const label of ['one', 'two']) {
      const payer = await makeOrganization(h.em(), `199 port payer ${label}`);
      await makeAddress(h.em(), payer, 'billing');
      const link = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${ids.branch}/related-payers`,
        cookies: ADMIN,
        payload: { payerOrganizationId: payer },
      });
      expect(link.statusCode, link.body).toBe(201);
      ids.payers.push(payer);
    }
  }, 180_000);

  afterAll(async () => {
    await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/related_payers.enabled/value',
      cookies: ADMIN,
      payload: { scope: 'all', value: false },
    });
    await teardownBackendServer(h);
  });

  it('several links and no payer named: a draft with an empty payer, which the share refuses until one is picked (US1-29)', async () => {
    const record = await create();
    expect(record.payerOrganizationId).toBeNull();
    expect(await payerOf(record.id)).toBeNull();

    const refused = await h.app.inject({ method: 'POST', url: `/api/v1/admin/quote-requests/${record.id}/share`, cookies: ADMIN });
    expect(refused.statusCode, refused.body).toBe(422);
    expect((refused.json() as { error: { code: string } }).error.code).toBe('RFQ_PAYER_REQUIRED');

    // The operator picks the payer through `change_parties` (a fill of the empty payer).
    const picked = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/quote-requests/${record.id}/parties`, cookies: ADMIN, payload: { payerOrganizationId: ids.payers[1] } });
    expect(picked.statusCode, picked.body).toBe(200);
    const shared = await h.app.inject({ method: 'POST', url: `/api/v1/admin/quote-requests/${record.id}/share`, cookies: ADMIN });
    expect(shared.statusCode, shared.body).toBe(200);
    const row = (await sql<{ payer_fixed_at: Date | null }>(`select "payer_fixed_at" from "quote_requests" where "id" = ?`, [record.id]))[0]!;
    expect(row.payer_fixed_at).not.toBeNull();
  });

  it('a named candidate is stored; a named non-candidate is refused RFQ_PAYER_NOT_CANDIDATE', async () => {
    const record = await create(ids.payers[0]);
    expect(record.payerOrganizationId).toBe(ids.payers[0]);

    let thrown: unknown;
    await create(randomUUID()).catch((error: unknown) => {
      thrown = error;
    });
    expect(thrown).toBeInstanceOf(HttpError);
    expect(thrown).toMatchObject({ statusCode: 422, code: ERROR_CODES.RFQ_PAYER_NOT_CANDIDATE, details: { code: 'not_candidate' } });
  });
});
