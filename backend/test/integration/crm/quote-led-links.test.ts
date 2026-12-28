import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatOpportunityReferenceToken } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import {
  CRM_ADMIN,
  CRM_API,
  assignCrmSalesRep,
  createCrmOpportunity,
  restoreDefaultCrmWorkflow,
  seedCrmAdmin,
  setCrmSetting,
  submitCrmQuoteRequest,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';

/**
 * `specs/209-quote-led-crm/` T044 (research R-13, FR-016, FR-032) — an active quote's
 * Opportunity names its quote and its payer wherever an Opportunity is rendered: the list, the
 * board, the detail, the document's Opportunity and the calendar. A classic Opportunity, and any
 * Opportunity while the mode is off, reads exactly as before: the fields are omitted (FR-003).
 */
describe('crm quote-led mode — where a quote’s opportunity is shown (R-13)', () => {
  let h: BackendServerHandle;
  let rep: { cookies: { b2b_session: string }; adminUserId: string; undo: () => void };
  let quote: { id: string; businessId: string; opportunityId: string; payerOrganizationId: string | null };
  let classicId: string;

  const sql = <T>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;
  const get = async (path: string) => {
    const res = await h.app.inject({ method: 'GET', url: `${CRM_API}${path}`, cookies: CRM_ADMIN });
    expect(res.statusCode, `${path}: ${res.body}`).toBe(200);
    return res.json() as unknown;
  };
  /** Every object in `json` whose `id` is `id` — wherever the response nests it. */
  function objectsWithId(json: unknown, id: string): Array<Record<string, unknown>> {
    const found: Array<Record<string, unknown>> = [];
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        if (record['id'] === id) found.push(record);
        Object.values(record).forEach(walk);
      }
    };
    walk(json);
    return found;
  }
  const one = (json: unknown, id: string) => {
    const [first, ...rest] = objectsWithId(json, id);
    expect(first, `an object with id ${id}`).toBeDefined();
    expect(rest).toEqual([]);
    return first!;
  };
  async function addEvent(opportunityId: string): Promise<void> {
    const startsAt = new Date(Date.UTC(2041, 2, 10, 8));
    const res = await h.app.inject({
      method: 'POST',
      url: `${CRM_API}/opportunities/${opportunityId}/events`,
      cookies: CRM_ADMIN,
      payload: {
        name: 'Call about the quote',
        allDay: false,
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + 3_600_000).toISOString(),
        timeZone: 'UTC',
      },
    });
    expect(res.statusCode, res.body).toBe(201);
  }
  const calendar = () =>
    get(`/calendar/events?${new URLSearchParams({ from: '2041-03-01T00:00:00.000Z', to: '2041-03-31T00:00:00.000Z', scope: 'all' })}`);
  const where = async (opportunityId: string) => {
    const [detail, list, board] = await Promise.all([
      get(`/opportunities/${opportunityId}`),
      get(`/opportunities?limit=100`),
      get(`/board`),
    ]);
    return {
      detail: (detail as { data: Record<string, unknown> }).data,
      list: one(list, opportunityId),
      board: one(board, opportunityId),
      calendar: (objectsWithId(await calendar(), opportunityId)[0] ?? null) as Record<string, unknown> | null,
    };
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    rep = await seedCrmAdmin(h.em(), 'quote-led-links-rep', ['crm:read', 'crm:write']);
    await assignCrmSalesRep(h.em(), TEST_ORGANIZATION_ID, rep.adminUserId);
    classicId = (await createCrmOpportunity(h)).id;
    await addEvent(classicId);
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    const submitted = await whenCrmEventSettled(h, 'rfq.created.v1', () => true, () => submitCrmQuoteRequest(h));
    const [row] = await sql<{ opportunity_id: string; business_id: string; payer_organization_id: string | null }>(
      `select p."opportunity_id", q."business_id", q."payer_organization_id"
         from "crm_quote_opportunities" p join "quote_requests" q on q."id" = p."quote_request_id"
        where p."quote_request_id" = ? and p."state" = 'created'`,
      [submitted.id],
    );
    expect(row, 'the quote got its opportunity').toBeDefined();
    quote = {
      id: submitted.id,
      businessId: row!.business_id,
      opportunityId: row!.opportunity_id,
      payerOrganizationId: row!.payer_organization_id,
    };
    await addEvent(quote.opportunityId);
  });

  afterAll(async () => {
    rep.undo();
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('an active quote’s opportunity names its quote in the detail, list, board, calendar and document reads', async () => {
    const seen = await where(quote.opportunityId);
    const named = { id: quote.id, businessId: quote.businessId };
    for (const [place, payload] of Object.entries({ detail: seen.detail, list: seen.list, board: seen.board })) {
      expect(payload['quoteRequest'], place).toEqual(named);
      expect(payload['quoteLed'], place).toBe(true);
    }
    expect(seen.calendar?.['quoteRequest']).toEqual(named);

    const document = (await get(`/documents/quote_request/${quote.id}/opportunity`)) as { data: Record<string, unknown> };
    expect(document.data).toMatchObject({ id: quote.opportunityId, quoteRequest: named, quoteLed: true });
  });

  it('the payer is named when the opportunity has one, and omitted when it has none', async () => {
    // The opportunity's own payer column is what is rendered; set both ways here, so neither case is vacuous.
    const setPayer = (payer: string | null) =>
      sql(`update "crm_opportunities" set "payer_organization_id" = ? where "id" = ?`, [payer, quote.opportunityId]);
    try {
      await setPayer(TEST_ORGANIZATION_ID);
      const [payer] = await sql<{ name: string }>(`select "name" from "organizations" where "id" = ?`, [TEST_ORGANIZATION_ID]);
      expect((await where(quote.opportunityId)).detail['payerOrganization']).toEqual({ id: TEST_ORGANIZATION_ID, name: payer!.name });
      await setPayer(null);
      expect((await where(quote.opportunityId)).detail).not.toHaveProperty('payerOrganization');
    } finally {
      await setPayer(quote.payerOrganizationId);
    }
  });

  it('a classic opportunity in the mode carries none of the fields', async () => {
    const seen = await where(classicId);
    for (const [place, payload] of Object.entries({ detail: seen.detail, list: seen.list, board: seen.board })) {
      for (const key of ['quoteRequest', 'quoteLed', 'payerOrganization']) expect(payload, `${place}.${key}`).not.toHaveProperty(key);
    }
    expect(seen.calendar).not.toBeNull();
    expect(seen.calendar).not.toHaveProperty('quoteRequest');
  });

  /**
   * The bell entry `crmNotifier` records for `targetAdminUserId` about `opportunityId` — its link —
   * with `admin_notifications`' port captured, so the composed notifier and resolver are what run.
   */
  async function bellLink(targetAdminUserId: string, opportunityId: string): Promise<string | null> {
    type RecordPort = { record: (input: { linkPath?: string | null }) => Promise<unknown> };
    type Notifier = { notify: (notification: Record<string, unknown>) => Promise<unknown> };
    const port = h.container.resolve<RecordPort>('adminNotificationRecordPort');
    const original = port.record;
    const links: Array<string | null> = [];
    port.record = async (input) => {
      links.push(input.linkPath ?? null);
      return {};
    };
    try {
      await h.container.resolve<Notifier>('crmNotifier').notify({
        kind: 'crm.opportunity.assigned',
        title: 'Assigned',
        titleMessage: { key: 'notifications.assigned' },
        targetAdminUserId,
        opportunityId,
      });
    } finally {
      port.record = original;
    }
    expect(links).toHaveLength(1);
    return links[0]!;
  }
  it('the bell leads a recipient the quote is hidden from to the opportunity (spec 222 FR-011)', async () => {
    const handler = await seedCrmAdmin(h.em(), 'quote-led-links-narrowed', ['crm:read', 'rfqs:handle']);
    const manager = await seedCrmAdmin(h.em(), 'quote-led-links-manager', ['crm:read', 'rfqs:handle', 'rfqs:see_all']);
    try {
      await setCrmSetting(h, 'quote_requests.visibility', 'own');
      expect(await bellLink(handler.adminUserId, quote.opportunityId)).toBe(`/crm/opportunities/${quote.opportunityId}`);
      expect(await bellLink(manager.adminUserId, quote.opportunityId)).toBe(`/quote-requests/${quote.id}`);
    } finally {
      await setCrmSetting(h, 'quote_requests.visibility', 'everyone');
      handler.undo();
      manager.undo();
    }
  });

  /** The classic opportunity's description mentions the quote's opportunity; its chips, as `cookies` reads them. */
  async function chips(cookies: Record<string, string>): Promise<unknown[]> {
    const description = `See ${formatOpportunityReferenceToken('opportunity', quote.opportunityId)}.`;
    const res = await h.app.inject({
      method: 'PATCH',
      url: `${CRM_API}/opportunities/${classicId}`,
      cookies: CRM_ADMIN,
      payload: { description },
    });
    expect(res.statusCode, res.body).toBe(200);
    const read = await h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities/${classicId}`, cookies });
    expect(read.statusCode, read.body).toBe(200);
    return (read.json() as { data: { references: unknown[] } }).data.references;
  }

  it('the bell leads a recipient to the quote — or nowhere, for one who may not open quotes (A-4)', async () => {
    const handler = await seedCrmAdmin(h.em(), 'quote-led-links-handler', ['crm:read', 'rfqs:handle']);
    try {
      expect(await bellLink(handler.adminUserId, quote.opportunityId)).toBe(`/quote-requests/${quote.id}`);
      expect(await bellLink(rep.adminUserId, quote.opportunityId)).toBeNull();
      expect(await bellLink(rep.adminUserId, classicId)).toBe(`/crm/opportunities/${classicId}`);
    } finally {
      handler.undo();
    }
  });

  it('a mention of a quote’s opportunity names the quote and leads to it — plain text without rfqs:handle (A-4)', async () => {
    const references = chips;
    expect(await references(CRM_ADMIN)).toEqual([
      { type: 'opportunity', id: quote.opportunityId, available: true, label: quote.businessId, url: `/quote-requests/${quote.id}` },
    ]);
    expect(await references(rep.cookies)).toEqual([
      { type: 'opportunity', id: quote.opportunityId, available: true, label: quote.businessId, url: null },
    ]);
  });

  it('a reader who may not open quotes is given the quote number, never its id; one who may is given both (Checkpoint B)', async () => {
    const quoteRequestAs = async (cookies: Record<string, string>) => {
      const read = async (path: string) => {
        const res = await h.app.inject({ method: 'GET', url: `${CRM_API}${path}`, cookies });
        expect(res.statusCode, `${path}: ${res.body}`).toBe(200);
        return res.json() as unknown;
      };
      const calendarPath = `/calendar/events?${new URLSearchParams({ from: '2041-03-01T00:00:00.000Z', to: '2041-03-31T00:00:00.000Z' })}`;
      const [detail, list, board, events] = await Promise.all([
        read(`/opportunities/${quote.opportunityId}`),
        read('/opportunities?limit=100'),
        read('/board'),
        read(calendarPath),
      ]);
      const event = objectsWithId(events, quote.opportunityId)[0];
      expect(event, 'the quote’s opportunity is on the calendar').toBeDefined();
      return {
        detail: (detail as { data: Record<string, unknown> }).data['quoteRequest'],
        list: one(list, quote.opportunityId)['quoteRequest'],
        board: one(board, quote.opportunityId)['quoteRequest'],
        calendar: event!['quoteRequest'],
      };
    };
    const handler = await seedCrmAdmin(h.em(), 'quote-led-links-reader', ['crm:read', 'rfqs:handle']);
    try {
      // rep holds crm:read and crm:write, never rfqs:handle.
      for (const [place, quoteRequest] of Object.entries(await quoteRequestAs(rep.cookies))) {
        expect(quoteRequest, place).toEqual({ businessId: quote.businessId });
        expect(quoteRequest, place).not.toHaveProperty('id');
      }
      for (const [place, quoteRequest] of Object.entries(await quoteRequestAs(handler.cookies))) {
        expect(quoteRequest, place).toEqual({ id: quote.id, businessId: quote.businessId });
      }
    } finally {
      handler.undo();
    }
  });

  it('with the mode off the quote’s opportunity reads as a classic one', async () => {
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    try {
      const seen = await where(quote.opportunityId);
      for (const [place, payload] of Object.entries({ detail: seen.detail, list: seen.list, board: seen.board })) {
        expect(payload, place).not.toHaveProperty('quoteRequest');
        expect(payload, place).not.toHaveProperty('quoteLed');
      }
      expect(seen.calendar).not.toHaveProperty('quoteRequest');
      const document = (await get(`/documents/quote_request/${quote.id}/opportunity`)) as { data: Record<string, unknown> };
      expect(document.data).not.toHaveProperty('quoteRequest');
      // The links are the CRM's own again, for everybody (FR-003).
      expect(await bellLink(rep.adminUserId, quote.opportunityId)).toBe(`/crm/opportunities/${quote.opportunityId}`);
      const [chip] = (await chips(rep.cookies)) as Array<{ label: string; url: string | null }>;
      expect(chip).toMatchObject({ url: `/crm/opportunities/${quote.opportunityId}` });
      expect(chip!.label).not.toBe(quote.businessId);
    } finally {
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    }
  });
});
