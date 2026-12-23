import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CustomFieldCarryReceiverPort, QuoteRequestCommandPort, QuoteRequestReadPort, RfqCustomerPort } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { withModulesDeactivated } from '../../helpers/modules-deactivated.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import { bindOrganizationToDefaultChannel } from '../../helpers/sales-channel-access.js';
import { providerFor, providerQuery } from '../../helpers/admin-search-fixtures.js';
import {
  AdminRole,
  AdminUser,
  CustomerAccount,
  Organization,
  OrganizationSalesRepAssignment,
  QuoteRequest,
} from '../../helpers/package-entities.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';

/**
 * `specs/222-quote-request-visibility/` — with `quote_requests.visibility` = `own`, a quote an
 * administrator may not see answers on **every** surface as one that does not exist.
 *
 * The administrator under test holds a custom role: platform-wide by reach (issue #957), so
 * nothing but the setting can hide a quote from them.
 */
describe('quote_requests.visibility [integration]', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();
  const PLATFORM = { b2b_session: 'stub-admin-session' };
  const SELLER = { b2b_session: `stub-222-seller-${stamp}` };
  const LEAD = { b2b_session: `stub-222-lead-${stamp}` };
  const UNKNOWN_ID = '00000000-0000-4000-8000-0000002200ff';
  const LIST = '/api/v1/admin/quote-requests';

  let sellerId: string;
  let leadId: string;
  let colleagueId: string;
  const orgs = { mine: '', foreign: '', unassigned: '' };
  const accounts = { mine: '', foreign: '', unassigned: '' };
  /** `hidden` and `unassigned` are the two the setting hides; the other three stay. */
  const quotes = { hidden: '', unassigned: '', myOrganization: '', authored: '', assigned: '' };

  type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';
  const call = (method: Method, url: string, cookies: Record<string, string>, payload?: unknown, version = 1) =>
    h.app.inject({
      method,
      url,
      cookies,
      headers: { 'if-match': `"${version}"` },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
  // Without `If-Match`: it names a quote's version in `call`.
  const putSetting = (payload: Record<string, unknown>) =>
    h.app.inject({ method: 'PUT', url: '/api/v1/admin/settings/quote_requests.visibility/value', cookies: PLATFORM, payload });
  const setVisibility = async (value: string) => {
    const res = await putSetting({ scope: 'all', value });
    expect(res.statusCode, res.body).toBeLessThan(300);
  };
  const raise = async (cookies: Record<string, string>, organizationId: string, customerAccountId: string) => {
    // `product_visibility_rules` ships off; on, it refuses the lines of a role it does not map.
    const res = await withModulesDeactivated(['product_visibility_rules'], () =>
      call('POST', LIST, cookies, {
        organizationId,
        customerAccountId,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 10 }],
      }),
    );
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  };
  const named = (ids: readonly string[]) =>
    Object.entries(quotes)
      .filter(([, id]) => ids.includes(id))
      .map(([name]) => name)
      .sort();
  const listed = async (cookies: Record<string, string>, query = '') => {
    // Only this file's quotes: one Organization at a time, whatever else the database holds.
    const names: string[] = [];
    let total = 0;
    for (const organizationId of Object.values(orgs)) {
      const res = await call('GET', `${LIST}?organizationId=${organizationId}${query}`, cookies);
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json() as { data: Array<{ id: string }>; pagination: { total: number } };
      names.push(...named(body.data.map((row) => row.id)));
      total += body.pagination.total;
    }
    return { names: names.sort(), total };
  };
  const asAdmin = <T>(id: string, fn: () => Promise<T>) =>
    runWithTenantContext({ mode: 'all', actor: { kind: 'admin', id } }, fn);
  const port = () => h.container.resolve('quoteRequestReadPort') as QuoteRequestReadPort;

  const ALL = ['assigned', 'authored', 'hidden', 'myOrganization', 'unassigned'];
  const OWN = ['assigned', 'authored', 'myOrganization'];

  /** Every admin route that names a quote by its id. */
  const byIdRoutes = (id: string): Array<[Method, string, unknown?]> => [
    ['GET', `${LIST}/${id}`],
    ['GET', `${LIST}/${id}/history`],
    ['GET', `${LIST}/${id}/line-catalog`],
    ['GET', `${LIST}/party-candidates?organizationId=${orgs.foreign}&quoteRequestId=${id}`],
    ['PATCH', `${LIST}/${id}`, { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: 9 }] }],
    ['POST', `${LIST}/${id}/share`, {}],
    ['PATCH', `${LIST}/${id}/parties`, { customerAccountId: accounts.foreign }],
    ['POST', `${LIST}/${id}/approve`, {}],
    ['POST', `${LIST}/${id}/prepare-customer-basket`, {}],
    ['POST', `${LIST}/${id}/cancel`, {}],
    ['POST', `${LIST}/${id}/assign`, { adminUserId: colleagueId }],
    ['GET', `${LIST}/${id}/document-templates`],
    ['PUT', `${LIST}/${id}/document-template`, { documentTemplateId: null }],
    ['GET', `${LIST}/${id}/pdf?language=en`],
    ['POST', `${LIST}/${id}/pdf/send`, { language: 'en', recipients: ['buyer@example.com'] }],
  ];

  beforeAll(async () => {
    h = await setupBackendServer();
    await withSystemScope('222: seed the visibility tenants', async () => {
      const em = h.orm.em.fork();
      const sales = ['rfqs:handle', 'customers:read', 'price_lists:read', 'catalog:read'];
      const role = (code: string, permissions: string[]) =>
        em.create(AdminRole, { code: `${code}_220_${stamp}`, name: `${code} (222)`, permissions });
      const seller = role('seller', sales);
      const lead = role('lead', [...sales, 'rfqs:see_all']);
      const org = (label: string) =>
        em.create(Organization, {
          name: `222 ${label} ${stamp}`,
          taxId: `PL220${label.slice(0, 1).toUpperCase()}${String(stamp).slice(-7)}`,
          status: 'active',
          vatStatus: 'vat_payer',
          registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-100', country: 'PL' },
        });
      const created = { mine: org('mine'), foreign: org('foreign'), unassigned: org('unassigned') };
      await em.persist([seller, lead, ...Object.values(created)]).flush();
      const admin = (label: string, adminRoleId: string) =>
        em.create(AdminUser, {
          email: `222-${label}-${stamp}@scope.local`,
          passwordHash: 'x'.repeat(60),
          adminRoleId,
          firstName: '222',
          lastName: label,
        });
      const me = admin('seller', seller.id);
      const boss = admin('lead', lead.id);
      const colleague = admin('colleague', seller.id);
      await em.persist([me, boss, colleague]).flush();
      sellerId = me.id;
      leadId = boss.id;
      colleagueId = colleague.id;
      em.create(OrganizationSalesRepAssignment, { organizationId: created.mine.id, adminUserId: me.id });
      em.create(OrganizationSalesRepAssignment, { organizationId: created.foreign.id, adminUserId: colleague.id });
      for (const key of ['mine', 'foreign', 'unassigned'] as const) {
        orgs[key] = created[key].id;
        const account = em.create(CustomerAccount, {
          organizationId: created[key].id,
          email: `222-${key}-${stamp}@scope.local`,
          passwordHash: 'x'.repeat(60),
          firstName: '222',
          lastName: key,
        });
        await em.persist(account).flush();
        accounts[key] = account.id;
      }
      await em.flush();
      ADMIN_COOKIES[SELLER.b2b_session] = { adminUserId: me.id };
      ADMIN_COOKIES[LEAD.b2b_session] = { adminUserId: boss.id };
    });
    for (const organizationId of Object.values(orgs)) await bindOrganizationToDefaultChannel(h, organizationId);
    quotes.hidden = await raise(PLATFORM, orgs.foreign, accounts.foreign);
    quotes.unassigned = await raise(PLATFORM, orgs.unassigned, accounts.unassigned);
    quotes.myOrganization = await raise(PLATFORM, orgs.mine, accounts.mine);
    quotes.authored = await raise(SELLER, orgs.foreign, accounts.foreign);
    quotes.assigned = await raise(PLATFORM, orgs.foreign, accounts.foreign);
    const assigned = await call('POST', `${LIST}/${quotes.assigned}/assign`, PLATFORM, { adminUserId: sellerId });
    expect(assigned.statusCode, assigned.body).toBe(200);
  }, 90_000);

  afterAll(async () => {
    if (h) await setVisibility('everyone');
    delete ADMIN_COOKIES[SELLER.b2b_session];
    delete ADMIN_COOKIES[LEAD.b2b_session];
    await teardownBackendServer(h);
  });

  it('ships as "everyone": the administrator sees every quote, as before', async () => {
    expect(await listed(SELLER)).toEqual({ names: ALL, total: 5 });
    expect((await call('GET', `${LIST}/${quotes.hidden}`, SELLER)).statusCode).toBe(200);
  });

  it('refuses a value for one sales channel, and one outside the two', async () => {
    const { code } = await withSystemScope('222: any sales channel', () => h.em().fork().findOneOrFail(SalesChannel, { active: true }));
    const scoped = await putSetting({ scope: 'subset', salesChannelCodes: [code], value: 'own' });
    expect(scoped.statusCode, scoped.body).toBe(400);
    const unknown = await putSetting({ scope: 'all', value: 'nobody' });
    expect(unknown.statusCode, unknown.body).toBe(400);
    expect(await listed(SELLER)).toEqual({ names: ALL, total: 5 });
  });

  describe('own', () => {
    beforeAll(() => setVisibility('own'));

    it('lists, with matching totals, only the quotes of the administrator', async () => {
      expect(await listed(SELLER)).toEqual({ names: OWN, total: 3 });
      expect(await listed(SELLER, '&assignmentScope=unassigned')).toEqual({ names: [], total: 0 });
      expect(await listed(LEAD)).toEqual({ names: ALL, total: 5 });
      expect(await listed(PLATFORM)).toEqual({ names: ALL, total: 5 });
    });

    it('answers a hidden quote as an unknown id on every route, and writes nothing', async () => {
      const stored = () =>
        withSystemScope('222: read the stored quote', async () => {
          const row = await h.em().fork().findOneOrFail(QuoteRequest, { id: quotes.hidden });
          return { version: row.version, status: row.status, assignee: row.assignedAdminUserId, contact: row.customerAccountId, shared: row.sharedWithCustomer };
        });
      const before = await stored();
      const errorOf = (body: string) => {
        if (!body.startsWith('{')) return 'not JSON';
        const { requestId: _requestId, ...error } = (JSON.parse(body) as { error?: Record<string, unknown> }).error ?? {};
        return error;
      };
      const answered: Record<string, number> = {};
      for (const [index, [method, url, payload]] of byIdRoutes(quotes.hidden).entries()) {
        const route = `${method} ${url.replace(quotes.hidden, ':id')}`;
        const hidden = await call(method, url, SELLER, payload, before.version);
        const unknown = await call(method, byIdRoutes(UNKNOWN_ID)[index]![1], SELLER, payload, before.version);
        answered[route] = hidden.statusCode;
        expect.soft(errorOf(hidden.body), route).toEqual(errorOf(unknown.body));
      }
      expect.soft(answered).toEqual(Object.fromEntries(Object.keys(answered).map((route) => [route, 404])));
      expect(await stored()).toEqual(before);
    });

    it('opens the quotes the administrator raised, is assigned to, or looks after — and all for rfqs:see_all', async () => {
      const opened = async (cookies: Record<string, string>) => {
        const names: string[] = [];
        for (const [name, id] of Object.entries(quotes)) {
          const statuses = await Promise.all(
            ['', '/history', '/document-templates'].map(async (path) => (await call('GET', `${LIST}/${id}${path}`, cookies)).statusCode),
          );
          if (statuses.every((status) => status === 200)) names.push(name);
        }
        return names.sort();
      };
      expect(await opened(SELLER)).toEqual(OWN);
      expect(await opened(LEAD)).toEqual(ALL);
    });

    it('leaves hidden quotes out of global search', async () => {
      const found = async (id: string) => {
        const hits = await asAdmin(id, () =>
          providerFor(h, 'quote_requests.quote_request').search(
            providerQuery(`222 foreign ${stamp}`, ['organizationName'], { limit: 20, adminUserId: id }),
          ),
        );
        return named(hits.hits.map((hit) => hit.id));
      };
      expect(await found(sellerId)).toEqual(['assigned', 'authored']);
      expect(await found(leadId)).toEqual(['assigned', 'authored', 'hidden']);
    });

    it('answers other modules, through the read port, by the administrator who asks', async () => {
      const ids = Object.values(quotes);
      const { businessId } = (await asAdmin(leadId, () => port().findById(quotes.hidden)))!;
      const asked = (id: string) =>
        asAdmin(id, async () => ({
          findByIds: named((await port().findByIds(ids)).map((quote) => quote.id)),
          open: named((await port().listOpenForOrganizations(Object.values(orgs))).map((quote) => quote.id)),
          amounts: named([...(await port().amountsOf(ids)).keys()]),
          byId: (await port().findById(quotes.hidden)) !== null,
          byNumber: (await port().findByBusinessId(businessId)) !== null,
          amount: (await port().amountOf(quotes.hidden)) !== null,
          lines: (await port().listItems(quotes.hidden)).length,
        }));
      expect(await asked(sellerId)).toEqual({ findByIds: OWN, open: OWN, amounts: OWN, byId: false, byNumber: false, amount: false, lines: 0 });
      const everything = { findByIds: ALL, open: ALL, amounts: ALL, byId: true, byNumber: true, amount: true, lines: 1 };
      expect(await asked(leadId)).toEqual(everything);
      expect((await asAdmin(sellerId, () => port().listItems(quotes.authored))).length).toBe(1);
      // Work of the platform itself is not an administrator's reading.
      expect(await withSystemScope('222: the system reads', async () => (await port().findByIds(ids)).length)).toBe(5);
    });

    it('takes no write from another module for a hidden quote', async () => {
      const writes = (quoteRequestId: string, organizationId: string) =>
        asAdmin(sellerId, async () => {
          const merges: string[] = [];
          const set = await (h.container.resolve('quoteRequestCommandPort') as QuoteRequestCommandPort)
            .setCustomFieldValues(quoteRequestId, async (current) => {
              merges.push(quoteRequestId);
              return current;
            })
            .then(() => 'written', (error: { statusCode?: number }) => error.statusCode);
          const carried = await (h.container.resolve('quoteRequestCustomFieldCarryPort') as CustomFieldCarryReceiverPort).receiveCarriedValues({
            recordId: quoteRequestId,
            organizationId,
            source: { entityType: 'opportunity', recordId: UNKNOWN_ID, reference: 'OPP-222', values: {} },
          });
          return { set, merged: merges.length, carried: carried.outcome };
        });
      expect(await writes(quotes.hidden, orgs.foreign)).toEqual({ set: 404, merged: 0, carried: 'not-found' });
      expect(await writes(quotes.authored, orgs.foreign)).toEqual({ set: 'written', merged: 1, carried: 'applied' });
    });

    it('leaves hidden quotes out of the customer screen and of a representative’s open count', async () => {
      // The customer screen lists shared quotes only.
      await withSystemScope('222: share two quotes', async () => {
        const em = h.em().fork();
        for (const quote of await em.find(QuoteRequest, { id: { $in: [quotes.hidden, quotes.authored] } })) quote.sharedWithCustomer = true;
        await em.flush();
      });
      const onCustomer = async (cookies: Record<string, string>) => {
        const res = await call('GET', `/api/v1/admin/customers/${accounts.foreign}/quote-requests`, cookies);
        expect(res.statusCode, res.body).toBe(200);
        return named((res.json() as { data: Array<{ id: string }> }).data.map((row) => row.id));
      };
      expect(await onCustomer(SELLER)).toEqual(['authored']);
      expect(await onCustomer(LEAD)).toEqual(['authored', 'hidden']);
      const openCount = async (cookies: Record<string, string>) => {
        const res = await call('GET', `/api/v1/admin/sales-reps/${colleagueId}/organizations`, cookies);
        expect(res.statusCode, res.body).toBe(200);
        return (res.json() as { data: Array<{ openRfqCount: number }> }).data.map((row) => row.openRfqCount);
      };
      expect(await openCount(SELLER)).toEqual([2]);
      expect(await openCount(LEAD)).toEqual([3]);
    });

    it('shows an administrator the quote they raised the customer’s way, as an order cloned to a quote is', async () => {
      const raised = (id: string) =>
        asAdmin(id, () =>
          (h.container.resolve('rfqService') as RfqCustomerPort).createForCustomer(
            { customerAccountId: accounts.foreign, organizationId: orgs.foreign },
            { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2 }] },
            { minimums: 'warn' },
          ),
        );
      const mine = await raised(sellerId);
      expect((await call('GET', `${LIST}/${mine.id}`, SELLER)).statusCode).toBe(200);
      // One who sees everything leaves it the customer's, so nobody is recorded as its creator.
      const customers = await raised(leadId);
      expect((await call('GET', `${LIST}/${customers.id}`, SELLER)).statusCode).toBe(404);
      expect((await asAdmin(leadId, () => port().findById(customers.id)))?.createdByAdminUserId).toBeNull();
    });

    it('a quote handed over is answered once more, then hidden from who handed it over', async () => {
      const before = (await call('GET', `${LIST}/${quotes.assigned}`, SELLER)).json() as { data: { version: number } };
      const handed = await call('POST', `${LIST}/${quotes.assigned}/assign`, SELLER, { adminUserId: colleagueId }, before.data.version);
      expect(handed.statusCode, handed.body).toBe(200);
      expect((handed.json() as { data: { id: string } }).data.id).toBe(quotes.assigned);
      expect((await call('GET', `${LIST}/${quotes.assigned}`, SELLER)).statusCode).toBe(404);
    });
  });
});
