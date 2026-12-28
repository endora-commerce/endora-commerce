import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import { bindOrganizationToDefaultChannel } from '../../helpers/sales-channel-access.js';
import { withModulesDeactivated } from '../../helpers/modules-deactivated.js';
import {
  AdminRole,
  AdminUser,
  CustomerAccount,
  Organization,
  OrganizationSalesRepAssignment,
} from '../../helpers/package-entities.js';

/**
 * `specs/219-quote-base-document/` T014 (SC-004, FR-014, contracts/customer-api.md §5) — an
 * administrator out of reach of one quote of a pair learns only that a related quote exists: no
 * id, number, status, count or history entry of it, in the detail, the history, the list, the PDF
 * download or the global search. Only broken data puts a pair across Organizations (a link never
 * crosses them), so the rows are moved there directly. The audit-log half of research R-04 is read
 * around a real derivation: a reader without `audit_log:read` is refused, and the states hold the
 * other quote's id, never its number.
 *
 * **Positive control**: the platform administrator, who reaches both, finds the other quote's id
 * and number in the same replies. The PDF draws its text in glyphs, so a search of its bytes finds
 * nothing either way: it is compared with the base's PDF without the link instead, and the control
 * is that renaming the base itself does change it.
 */
describe('base quote chain — an administrator out of reach learns only that a related quote exists', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();
  const PLATFORM = { b2b_session: 'stub-admin-session' };
  const REP_SESSION = `stub-219-rep-${stamp}`;
  const REP = { b2b_session: REP_SESSION };
  let own: string;
  let foreign: string;
  let ownAccount: string;
  let base: { id: string; businessId: string };
  let derived: { id: string; businessId: string };
  const realDerivations: string[] = [];

  const sql = <T = unknown>(statement: string, params: unknown[] = []): Promise<T> =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.orm.em.fork();
    const grants = ['rfqs:handle', 'customers:read'];
    let role = await em.findOne(AdminRole, { code: 'sales_representative' });
    if (!role) role = em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: grants });
    else role.permissions = Array.from(new Set([...role.permissions, ...grants]));
    await em.persist(role).flush();
    const org = (label: string) =>
      em.create(Organization, {
        name: `219 chain ${label}`,
        taxId: `PL219C${label}${String(stamp).slice(-7)}`,
        status: 'active',
        vatStatus: 'vat_payer',
        registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-100', country: 'PL' },
      });
    const ownOrg = org('O');
    const foreignOrg = org('F');
    await em.persist([ownOrg, foreignOrg]).flush();
    own = ownOrg.id;
    foreign = foreignOrg.id;
    const rep = em.create(AdminUser, {
      email: `219-rep-${stamp}@scope.local`,
      passwordHash: 'x'.repeat(60),
      adminRoleId: role.id,
      firstName: '219',
      lastName: 'rep',
    });
    const otherRep = em.create(AdminUser, {
      email: `219-other-${stamp}@scope.local`,
      passwordHash: 'x'.repeat(60),
      adminRoleId: role.id,
      firstName: '219',
      lastName: 'other',
    });
    await em.persist([rep, otherRep]).flush();
    // The foreign Organization is another representative's: one nobody is assigned to is in every reach.
    await em
      .persist([
        em.create(OrganizationSalesRepAssignment, { organizationId: own, adminUserId: rep.id }),
        em.create(OrganizationSalesRepAssignment, { organizationId: foreign, adminUserId: otherRep.id }),
      ])
      .flush();
    const account = em.create(CustomerAccount, {
      organizationId: own,
      email: `219-chain-${stamp}@scope.local`,
      passwordHash: 'x'.repeat(60),
      firstName: '219',
      lastName: 'own',
    });
    await em.persist(account).flush();
    ownAccount = account.id;
    ADMIN_COOKIES[REP_SESSION] = { adminUserId: rep.id };
    await bindOrganizationToDefaultChannel(h, own);

    const raise = async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/quote-requests',
        cookies: PLATFORM,
        payload: { organizationId: own, customerAccountId: ownAccount, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 10 }] },
      });
      expect(res.statusCode, res.body).toBe(201);
      const { id } = (res.json() as { data: { id: string } }).data;
      // A number no other text of a reply can contain by chance (a fresh database numbers from 1).
      const businessId = `Q219-${randomUUID().slice(0, 8)}`;
      await sql(`update "quote_requests" set "business_id" = ? where "id" = ?`, [businessId, id]);
      return { id, businessId };
    };
    base = await raise();
    derived = await raise();
    await sql(`update "quote_requests" set "base_quote_request_id" = ?, "base_quote_on_share" = 'close' where "id" = ?`, [base.id, derived.id]);
    await sql(
      `insert into "quote_request_events" ("id","quote_request_id","event_type","payload","actor_admin_user_id","created_at")
       values (?, ?, 'superseded', ?::jsonb, null, now())`,
      [randomUUID(), base.id, JSON.stringify({ type: 'superseded', supersededByRfqId: derived.id })],
    );
    await sql(
      `insert into "quote_request_events" ("id","quote_request_id","event_type","payload","created_at") values (?, ?, 'note-added', ?::jsonb, now())`,
      [randomUUID(), derived.id, JSON.stringify({ type: 'note-added', note: 'x', baseRfqId: base.id, sourceRfqId: base.id })],
    );
  }, 120_000);

  afterAll(async () => {
    delete ADMIN_COOKIES[REP_SESSION];
    await sql(`update "quote_requests" set "base_quote_request_id" = null where "id" in (?${', ?'.repeat(realDerivations.length)})`, [
      derived.id,
      ...realDerivations,
    ]);
    await teardownBackendServer(h);
  });

  const body = async (url: string, as: Record<string, string>) => {
    const res = await h.app.inject({ method: 'GET', url, cookies: as });
    expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
    return res.body;
  };

  const replies = async (subject: { id: string }, as: Record<string, string>) => ({
    detail: await body(`/api/v1/admin/quote-requests/${subject.id}`, as),
    history: await body(`/api/v1/admin/quote-requests/${subject.id}/history`, as),
    list: await body('/api/v1/admin/quote-requests?pageSize=200', as),
    // The prefill of a quote based on this one names this quote only, never one related to it.
    draft: await body(`/api/v1/admin/quote-requests/${subject.id}/derivation-draft`, as),
  });

  function expectNoTrace(bodies: Record<string, string>, quote: { id: string; businessId: string }): void {
    for (const [reply, text] of Object.entries(bodies)) {
      for (const needle of [quote.id, quote.businessId, quote.id.slice(0, 8)]) {
        expect(text.includes(needle), `${reply} holds ${needle}`).toBe(false);
      }
    }
  }

  it('the base out of reach: the derived quote’s replies hold the flag and nothing of the base', async () => {
    await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [foreign, base.id]);
    try {
      const bodies = await replies(derived, REP);
      expectNoTrace(bodies, base);
      const detail = JSON.parse(bodies.detail) as { data: Record<string, unknown> };
      expect(detail.data).toMatchObject({ baseQuote: null, baseQuoteOutOfReach: true, baseQuoteOnShare: null });
      // Positive control: the platform administrator reaches both and is told the base.
      expect(bodies.draft).toContain(derived.businessId);
      const platform = await replies(derived, PLATFORM);
      expect(platform.detail).toContain(base.id);
      expect(platform.detail).toContain(base.businessId);
      expect(platform.history).toContain(base.businessId);
    } finally {
      await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [own, base.id]);
    }
  });

  it('the derived quote out of reach: the base’s replies hold the flag and nothing of it — no entry, no count', async () => {
    await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [foreign, derived.id]);
    try {
      const bodies = await replies(base, REP);
      expectNoTrace(bodies, derived);
      const detail = JSON.parse(bodies.detail) as { data: Record<string, unknown> };
      expect(detail.data).toMatchObject({ derivedQuotes: [], derivedQuotesOutOfReach: true });
      const history = JSON.parse(bodies.history) as { data: { entries: Array<{ kind: string; relatedQuote?: unknown }> } };
      expect(history.data.entries.map((entry) => entry.kind)).not.toContain('derived_quote_created');
      expect(history.data.entries.find((entry) => entry.kind === 'superseded')?.relatedQuote).toBeNull();
      expect(bodies.draft).toContain(base.businessId);
      // Positive control: the platform administrator is told the derived quote, by id and number.
      const platform = await replies(base, PLATFORM);
      for (const reply of ['detail', 'history'] as const) {
        expect(platform[reply]).toContain(derived.id);
        expect(platform[reply]).toContain(derived.businessId);
      }
    } finally {
      await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [own, derived.id]);
    }
  });

  it('both in reach: the representative is told both, each way', async () => {
    const onBase = await replies(base, REP);
    const onDerived = await replies(derived, REP);
    expect(onBase.detail).toContain(derived.businessId);
    expect(onBase.history).toContain(derived.businessId);
    expect(onDerived.detail).toContain(base.businessId);
  });

  /** The base's PDF as `as` downloads it, its creation date and file id removed: the only bytes two renders differ in. */
  const pdf = async (as: Record<string, string>) => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/quote-requests/${base.id}/pdf`, cookies: as });
    expect(res.statusCode, res.body).toBe(200);
    return res.rawPayload
      .toString('latin1')
      .replace(/\(D:\d{14}Z\)/g, '(D:-)')
      .replace(/\/ID \[<[0-9a-f]+> <[0-9a-f]+>\]/g, '/ID [-]');
  };
  const search = (as: Record<string, string>) => body('/api/v1/admin/global-search?q=Q219-&language=en', as);

  it('the derived quote out of reach: the base’s PDF is the one without the link, and the global search names nothing of it', async () => {
    await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [foreign, derived.id]);
    try {
      const linked = await pdf(REP);
      await sql(`update "quote_requests" set "base_quote_request_id" = null where "id" = ?`, [derived.id]);
      let unlinked: string;
      try {
        unlinked = await pdf(REP);
      } finally {
        await sql(`update "quote_requests" set "base_quote_request_id" = ? where "id" = ?`, [base.id, derived.id]);
      }
      expect(linked).toBe(unlinked);
      expectNoTrace({ pdf: linked }, derived);
      // Control: the comparison sees the base's own number.
      await sql(`update "quote_requests" set "business_id" = ? where "id" = ?`, [`Q219-${randomUUID().slice(0, 8)}`, base.id]);
      try {
        expect(await pdf(REP)).not.toBe(linked);
      } finally {
        await sql(`update "quote_requests" set "business_id" = ? where "id" = ?`, [base.businessId, base.id]);
      }

      const found = await search(REP);
      expect(found).toContain(base.businessId);
      expectNoTrace({ search: found }, derived);
      // Positive control: the platform administrator's search finds both.
      const platform = await search(PLATFORM);
      expect(platform).toContain(derived.id);
      expect(platform).toContain(derived.businessId);
    } finally {
      await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [own, derived.id]);
    }
  });

  it('the base out of reach: the global search names nothing of it', async () => {
    await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [foreign, base.id]);
    try {
      const found = await search(REP);
      expect(found).toContain(derived.businessId);
      expectNoTrace({ search: found }, base);
      expect(await search(PLATFORM)).toContain(base.businessId);
    } finally {
      await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [own, base.id]);
    }
  });

  it('the audit log (research R-04): refused without audit_log:read; a derivation’s states name the other quote by id, never by number', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/quote-requests',
      cookies: PLATFORM,
      payload: {
        organizationId: own,
        customerAccountId: ownAccount,
        baseQuoteRequestId: base.id,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json() as { data: { id: string } }).data.id;
    realDerivations.push(id);
    const number = `Q219-${randomUUID().slice(0, 8)}`;
    await sql(`update "quote_requests" set "business_id" = ? where "id" = ?`, [number, id]);
    const auditOf = (objectId: string, as: Record<string, string>) =>
      h.app.inject({ method: 'GET', url: `/api/v1/admin/audit-log?filter[objectId]=${objectId}`, cookies: as });

    for (const objectId of [id, base.id]) {
      const refused = await auditOf(objectId, REP);
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.body).not.toContain(base.businessId);
      expect(refused.body).not.toContain(number);
    }
    const ofDerivation = await auditOf(id, PLATFORM);
    expect(ofDerivation.statusCode, ofDerivation.body).toBe(200);
    const rows = (ofDerivation.json() as { data: Array<{ action: string; stateAfter: Record<string, unknown> | null }> }).data;
    // Positive control: the derivation's state names its base, by id.
    expect(rows.find((row) => row.action === 'quote_request.create_on_behalf')?.stateAfter).toMatchObject({ baseQuoteRequestId: base.id });
    expect(ofDerivation.body).not.toContain(base.businessId);
    const ofBase = await auditOf(base.id, PLATFORM);
    expect(ofBase.statusCode, ofBase.body).toBe(200);
    expect(ofBase.body).not.toContain(number);
    expect(ofBase.body).not.toContain(id);
  });

  /**
   * T032 — through the real writes. A quote raised and renumbered on the platform administrator's
   * route, so a search for its number means something.
   */
  async function raised(): Promise<{ id: string; businessId: string }> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/quote-requests',
      cookies: PLATFORM,
      payload: { organizationId: own, customerAccountId: ownAccount, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 10 }] },
    });
    expect(res.statusCode, res.body).toBe(201);
    const { id } = (res.json() as { data: { id: string } }).data;
    const businessId = `Q219-${randomUUID().slice(0, 8)}`;
    await sql(`update "quote_requests" set "business_id" = ? where "id" = ?`, [businessId, id]);
    return { id, businessId };
  }
  async function derivedFrom(of: { id: string }): Promise<{ id: string; businessId: string }> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/quote-requests',
      cookies: PLATFORM,
      payload: { organizationId: own, customerAccountId: ownAccount, baseQuoteRequestId: of.id, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 9 }] },
    });
    expect(res.statusCode, res.body).toBe(201);
    const { id } = (res.json() as { data: { id: string } }).data;
    realDerivations.push(id);
    const businessId = `Q219-${randomUUID().slice(0, 8)}`;
    await sql(`update "quote_requests" set "business_id" = ? where "id" = ?`, [businessId, id]);
    return { id, businessId };
  }
  const auditRows = async (objectId: string) => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/audit-log?filter[objectId]=${objectId}`, cookies: PLATFORM });
    expect(res.statusCode, res.body).toBe(200);
    return { body: res.body, rows: (res.json() as { data: Array<{ action: string; stateBefore: unknown; stateAfter: unknown }> }).data };
  };

  it('T032 — the audit states of a choice change and of a closure hold ids and codes, never the other quote’s number', async () => {
    const a = await raised();
    const b = await derivedFrom(a);
    expect((await h.app.inject({ method: 'PUT', url: `/api/v1/admin/quote-requests/${b.id}/base-quote-choice`, cookies: PLATFORM, payload: { onShare: 'keep_open' } })).statusCode).toBe(200);
    expect((await h.app.inject({ method: 'PUT', url: `/api/v1/admin/quote-requests/${b.id}/base-quote-choice`, cookies: PLATFORM, payload: { onShare: 'close' } })).statusCode).toBe(200);
    const shared = await h.app.inject({ method: 'POST', url: `/api/v1/admin/quote-requests/${b.id}/share`, cookies: PLATFORM, payload: {} });
    expect(shared.statusCode, shared.body).toBe(200);
    const ofB = await auditRows(b.id);
    expect(ofB.rows.filter((row) => row.action === 'quote_request.set_base_quote_choice').map((row) => row.stateAfter)).toEqual(
      expect.arrayContaining([expect.objectContaining({ baseQuoteOnShare: 'keep_open' }), expect.objectContaining({ baseQuoteOnShare: 'close' })]),
    );
    expect(ofB.body).not.toContain(a.businessId);
    const ofA = await auditRows(a.id);
    // Positive control: the closure names B, by id.
    expect(ofA.rows.find((row) => row.action === 'quote_request.supersede')?.stateAfter).toMatchObject({ status: 'Superseded', supersededByQuoteRequestId: b.id });
    expect(ofA.body).not.toContain(b.businessId);
  });

  it('T032 — the refusal of a share that would close an accepted base names its status only', async () => {
    const a = await raised();
    const b = await derivedFrom(a);
    await sql(`update "quote_requests" set "status" = 'Approved', "approved_at" = now() where "id" = ?`, [a.id]);
    const refused = await h.app.inject({ method: 'POST', url: `/api/v1/admin/quote-requests/${b.id}/share`, cookies: REP, payload: {} });
    expect(refused.statusCode, refused.body).toBe(409);
    expect((refused.json() as { error: { code: string; details: unknown } }).error).toMatchObject({ code: 'RFQ_BASE_QUOTE_ACCEPTED', details: { status: 'Approved' } });
    expectNoTrace({ refusal: refused.body }, a);
  });

  it('T032 — a closed base whose derived quote is out of reach: its replies say it was superseded and name nothing of the derived quote', async () => {
    const a = await raised();
    const b = await derivedFrom(a);
    expect((await h.app.inject({ method: 'POST', url: `/api/v1/admin/quote-requests/${b.id}/share`, cookies: PLATFORM, payload: {} })).statusCode).toBe(200);
    // Positive control, in reach: the base's history names the derived quote.
    expect(await body(`/api/v1/admin/quote-requests/${a.id}/history`, REP)).toContain(b.businessId);
    await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [foreign, b.id]);
    try {
      const bodies = await replies(a, REP);
      expectNoTrace(bodies, b);
      expect(bodies.detail).toContain('"status":"Superseded"');
      expect(bodies.detail).toContain('"derivedQuotesOutOfReach":true');
      expect(bodies.history).toContain('superseded');
    } finally {
      await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [own, b.id]);
    }
  });

  /**
   * `specs/222-quote-request-visibility/` beside this chain (review round 4): with
   * `quote_requests.visibility` = `own`, a quote an administrator may not see reads exactly like one
   * out of their reach. The seller holds a custom role — platform-wide by reach, assigned nowhere,
   * without `rfqs:see_all` — so nothing but the setting hides a quote from them; the lead holds
   * `rfqs:see_all`, the control.
   */
  describe('quote_requests.visibility = own', () => {
    const SELLER = { b2b_session: `stub-219-own-seller-${stamp}` };
    const LEAD = { b2b_session: `stub-219-own-lead-${stamp}` };
    let sellerId = '';
    const QR = '/api/v1/admin/quote-requests';
    const setVisibility = async (value: string) => {
      const res = await h.app.inject({
        method: 'PUT',
        url: '/api/v1/admin/settings/quote_requests.visibility/value',
        cookies: PLATFORM,
        payload: { scope: 'all', value },
      });
      expect(res.statusCode, res.body).toBeLessThan(300);
    };
    const assignTo = async (quote: { id: string }, adminUserId: string) => {
      const res = await h.app.inject({ method: 'POST', url: `${QR}/${quote.id}/assign`, cookies: PLATFORM, payload: { adminUserId } });
      expect(res.statusCode, res.body).toBe(200);
    };
    const versionOf = async (id: string) =>
      (await sql<Array<{ version: number }>>(`select "version" from "quote_requests" where "id" = ?`, [id]))[0]!.version;
    const rowOf = async (id: string) =>
      (
        await sql<Array<{ status: string; superseded_at: unknown; base_quote_on_share: string | null }>>(
          `select "status", "superseded_at", "base_quote_on_share" from "quote_requests" where "id" = ?`,
          [id],
        )
      )[0]!;
    /** A base the seller may not see, and a quote based on it that is assigned to them. */
    const hiddenBase = async () => {
      const a = await raised();
      const b = await derivedFrom(a);
      await assignTo(b, sellerId);
      return { a, b };
    };

    beforeAll(async () => {
      const em = h.orm.em.fork();
      const grants = ['rfqs:handle', 'customers:read', 'price_lists:read', 'catalog:read'];
      const seller = em.create(AdminRole, { code: `seller_219_own_${stamp}`, name: 'seller (219 own)', permissions: grants });
      const lead = em.create(AdminRole, { code: `lead_219_own_${stamp}`, name: 'lead (219 own)', permissions: [...grants, 'rfqs:see_all'] });
      await em.persist([seller, lead]).flush();
      const user = (label: string, adminRoleId: string) =>
        em.create(AdminUser, { email: `219-own-${label}-${stamp}@scope.local`, passwordHash: 'x'.repeat(60), adminRoleId, firstName: '219', lastName: label });
      const me = user('seller', seller.id);
      const boss = user('lead', lead.id);
      await em.persist([me, boss]).flush();
      sellerId = me.id;
      ADMIN_COOKIES[SELLER.b2b_session] = { adminUserId: me.id };
      ADMIN_COOKIES[LEAD.b2b_session] = { adminUserId: boss.id };
      await setVisibility('own');
    });
    afterAll(async () => {
      await setVisibility('everyone');
      delete ADMIN_COOKIES[SELLER.b2b_session];
      delete ADMIN_COOKIES[LEAD.b2b_session];
    });

    it('the panel and the history of a quote whose base is hidden hold the flag and nothing of the base', async () => {
      const { a, b } = await hiddenBase();
      const detail = await body(`${QR}/${b.id}`, SELLER);
      const history = await body(`${QR}/${b.id}/history`, SELLER);
      expectNoTrace({ detail, history }, a);
      expect((JSON.parse(detail) as { data: Record<string, unknown> }).data).toMatchObject({
        baseQuote: null,
        baseQuoteOutOfReach: true,
        baseQuoteOnShare: null,
      });
      // Control: `rfqs:see_all` lifts the rule.
      const lead = JSON.parse(await body(`${QR}/${b.id}`, LEAD)) as { data: { baseQuote: { id: string } | null } };
      expect(lead.data.baseQuote?.id).toBe(a.id);
      expect(await body(`${QR}/${b.id}/history`, LEAD)).toContain(a.businessId);
    });

    it('a quote whose derived quote is hidden says one exists and names nothing of it', async () => {
      const a = await raised();
      const b = await derivedFrom(a);
      await assignTo(a, sellerId);
      const detail = await body(`${QR}/${a.id}`, SELLER);
      const history = await body(`${QR}/${a.id}/history`, SELLER);
      expectNoTrace({ detail, history }, b);
      expect((JSON.parse(detail) as { data: Record<string, unknown> }).data).toMatchObject({ derivedQuotes: [], derivedQuotesOutOfReach: true });
      expect(await body(`${QR}/${a.id}`, LEAD)).toContain(b.businessId);
    });

    it('the share of a quote the administrator may not see answers 404 before it takes any lock', async () => {
      // Maintainer's follow-up: the first, plain read judged only the reach, so the hidden quote's 404
      // came after the orders lock on its base and both row locks. Another transaction holds A's
      // orders lock and B's row: a share that took either first would wait, and `pg_locks` says so.
      const a = await raised();
      const b = await derivedFrom(a); // choice *close*, not assigned to the seller: hidden from them
      let release!: () => void;
      let ready!: () => void;
      const holding = new Promise<void>((done) => (ready = done));
      const held = h.orm.em.fork().transactional(async (tx) => {
        await tx.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`orders.source_quote_request_id:${a.id}`]);
        await tx.execute('select "id" from "quote_requests" where "id" = ? for share', [b.id]);
        ready();
        await new Promise<void>((done) => (release = done));
      });
      await holding;
      /** Whether `request` waits on a lock before it answers: `pg_locks` polled until it does either. */
      const waitsOnALock = async (request: Promise<unknown>): Promise<boolean> => {
        let answered = false;
        void request.finally(() => (answered = true)).catch(() => undefined);
        while (!answered) {
          const [row] = await sql<Array<{ n: number }>>(
            `select count(*)::int as "n" from pg_locks l join pg_stat_activity a on a."pid" = l."pid"
              where not l."granted" and a."datname" = current_database() and a."pid" <> pg_backend_pid()`,
          );
          if (row!.n > 0) return true;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return false;
      };
      try {
        const hidden = h.app.inject({ method: 'POST', url: `${QR}/${b.id}/share`, cookies: SELLER, payload: {} });
        expect(await waitsOnALock(hidden), 'the share of a hidden quote waited on a lock').toBe(false);
        const res = await hidden;
        expect(res.statusCode, res.body).toBe(404);
        // Positive control: the platform administrator, who sees B, does wait on those locks.
        const visible = h.app.inject({ method: 'POST', url: `${QR}/${b.id}/share`, cookies: PLATFORM, payload: {} });
        expect(await waitsOnALock(visible)).toBe(true);
        release();
        expect((await visible).statusCode).toBe(200);
      } finally {
        release?.();
        await held;
      }
    });

    it('the share of a quote whose base is hidden neither closes the base nor tells its status', async () => {
      const { a, b } = await hiddenBase();
      // Accepted meanwhile: a share that may act on it would be refused, naming the status.
      await sql(`update "quote_requests" set "status" = 'Approved', "approved_at" = now() where "id" = ?`, [a.id]);
      const res = await h.app.inject({ method: 'POST', url: `${QR}/${b.id}/share`, cookies: SELLER, payload: {} });
      expect(res.statusCode, res.body).toBe(200);
      expectNoTrace({ share: res.body }, a);
      expect(await rowOf(a.id)).toMatchObject({ status: 'Approved', superseded_at: null });
      expect((await rowOf(b.id)).base_quote_on_share).toBeNull();
      // Control: the lead's share of another such quote closes its base.
      const control = await hiddenBase();
      const shared = await h.app.inject({ method: 'POST', url: `${QR}/${control.b.id}/share`, cookies: LEAD, payload: {} });
      expect(shared.statusCode, shared.body).toBe(200);
      expect((await rowOf(control.a.id)).status).toBe('Superseded');
    });

    it('the choice of a quote whose base is hidden answers as an unknown quote', async () => {
      const { b } = await hiddenBase();
      const put = (cookies: Record<string, string>, version: number) =>
        h.app.inject({ method: 'PUT', url: `${QR}/${b.id}/base-quote-choice`, cookies, headers: { 'if-match': `"${version}"` }, payload: { onShare: 'keep_open' } });
      const refused = await put(SELLER, await versionOf(b.id));
      expect(refused.statusCode, refused.body).toBe(404);
      const allowed = await put(LEAD, await versionOf(b.id));
      expect(allowed.statusCode, allowed.body).toBe(200);
    });

    it('a quote cannot be based on a hidden one: the prefill and the create answer as an unknown id', async () => {
      const a = await raised();
      const createFrom = (cookies: Record<string, string>) =>
        withModulesDeactivated(['product_visibility_rules'], () =>
          h.app.inject({
            method: 'POST',
            url: QR,
            cookies,
            payload: { organizationId: own, customerAccountId: ownAccount, baseQuoteRequestId: a.id, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 9 }] },
          }),
        );
      const draft = await h.app.inject({ method: 'GET', url: `${QR}/${a.id}/derivation-draft`, cookies: SELLER });
      expect(draft.statusCode, draft.body).toBe(404);
      const refused = await createFrom(SELLER);
      expect(refused.statusCode, refused.body).toBe(404);
      expectNoTrace({ create: refused.body }, a);
      const allowed = await createFrom(LEAD);
      expect(allowed.statusCode, allowed.body).toBe(201);
      realDerivations.push((allowed.json() as { data: { id: string } }).data.id);
    });
  });
});
