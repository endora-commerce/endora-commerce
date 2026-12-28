import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { CUSTOMER_COOKIES } from '../../helpers/test-actors.js';
import { holdCommand, waitUntilBlocked } from '../../helpers/hold-command.js';
import { markUnsharedForTest, shareQuoteRequestForTest } from '../../helpers/quote-request-share.js';
import { makeAddress, makeOrganization } from '../related_payers/fixtures.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';
/** The statement each side waits in: the branch change's row lock, a creation's read of its base. */
const BRANCH_CHANGE_WAITS = /"quote_requests"[\s\S]*for update/i;
const CREATION_WAITS = /"quote_requests"[\s\S]*for share/i;

/**
 * `specs/219-quote-base-document/` T019, T020 (FR-009, FR-024, research R-06 last row, R-08) — a
 * creation linked to a base quote against a branch change of that base, **forced** in both orders
 * as T031 describes: the first operation is held inside its own transaction, after its locks were
 * taken, until `pg_locks` shows the second one waiting on the base's row; then it commits. Each case
 * fails if that wait is never seen.
 *
 *  - Creation first: the branch change, reading the chain after its row lock, sees the new link and
 *    is refused `RFQ_BASE_QUOTE_ORGANIZATION_FIXED`.
 *  - Branch change first: the creation reads the base's new Organization under `for share`. A
 *    derivation is refused `RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH`; *Submit again* creates the
 *    request without a link.
 *
 * Either way a linked pair ends in one Organization.
 *
 * ***Submit again* cannot meet a branch change through the routes alone.** A customer resubmits only
 * a quote shared with them, a branch changes only while the quote is unshared, and nothing unshares
 * a quote. The lock is the second line behind that rule, so the overlap is forced by one step of
 * broken data: the source is marked unshared after the customer's read of it and before the
 * resubmit's Command runs — the window `resubmit` itself leaves between the two.
 */
describe('a creation linked to a base quote against a branch change of that base, forced in both orders', () => {
  let h: BackendServerHandle;
  const ids = { head: '', a: '', b: '', a1: '', b1: '' };
  const cookies: string[] = [];
  const quotes: string[] = [];
  let customerA1: Record<string, string>;

  const sql = <T>(statement: string, params: unknown[] = []) => h.em().fork().getConnection().execute<T[]>(statement, params);
  const errorCode = (res: { json(): unknown }) => (res.json() as { error: { code: string } }).error.code;
  const change = (id: string) =>
    h.app.inject({ method: 'PATCH', url: `${QR}/${id}/parties`, cookies: ADMIN, payload: { organizationId: ids.b, customerAccountId: ids.b1 } });
  const derive = (base: string) =>
    h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: {
        organizationId: ids.a,
        customerAccountId: ids.a1,
        baseQuoteRequestId: base,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
      },
    });
  const resubmit = (source: string) =>
    h.app.inject({ method: 'POST', url: `/api/v1/quote-requests/${source}/resubmit`, cookies: customerA1, payload: {} });

  async function account(organizationId: string, label: string): Promise<string> {
    const em = h.em().fork();
    const created = em.create(CustomerAccount, {
      organizationId,
      email: `219-race-${label}-${randomUUID().slice(0, 8)}@branch-races.example`,
      passwordHash: 'x',
      firstName: '219',
      lastName: label,
    });
    await em.persist(created).flush();
    const cookie = `stub-219-race-${label}-${created.id.slice(0, 8)}`;
    CUSTOMER_COOKIES[cookie] = { customerAccountId: created.id, organizationId };
    cookies.push(cookie);
    return created.id;
  }

  async function branchUnderHead(label: string): Promise<string> {
    const id = await makeOrganization(h.em(), `219 race ${label}`);
    await withSystemScope('219 branch races: a branch below the head office', () =>
      sql(`update "organizations" set "parent_id" = ?, "path" = ? where "id" = ?`, [ids.head, `/${ids.head}/${id}/`, id]),
    );
    return id;
  }

  /** A's draft in branch `a`, for contact `a1`. */
  async function draft(): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: { organizationId: ids.a, customerAccountId: ids.a1, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 10 }] },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    quotes.push(id);
    return id;
  }

  const organizationOf = async (id: string) =>
    (await sql<{ organization_id: string }>(`select "organization_id" from "quote_requests" where "id" = ?`, [id]))[0]!.organization_id;

  /** Every quote linked to `base` is of its Organization. */
  async function expectLinkedPairsInOneOrganization(base: string): Promise<void> {
    const crossing = await sql<{ id: string }>(
      `select d."id" from "quote_requests" d join "quote_requests" b on b."id" = d."base_quote_request_id"
        where b."id" = ? and d."organization_id" <> b."organization_id"`,
      [base],
    );
    expect(crossing).toEqual([]);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    ids.head = await makeOrganization(h.em(), '219 race head');
    ids.a = await branchUnderHead('A');
    ids.b = await branchUnderHead('B');
    ids.a1 = await account(ids.a, 'a1');
    ids.b1 = await account(ids.b, 'b1');
    customerA1 = { b2b_session: cookies[0]! };
    const enabled = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/related_payers.enabled/value',
      cookies: ADMIN,
      payload: { scope: 'all', value: true },
    });
    expect(enabled.statusCode, enabled.body).toBe(200);
    // One payer for both branches: a quote moves only to a branch its payer pays for (#3309).
    await makeAddress(h.em(), ids.head, 'billing');
    for (const branch of [ids.a, ids.b]) {
      const linked = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${branch}/related-payers`,
        cookies: ADMIN,
        payload: { payerOrganizationId: ids.head },
      });
      expect(linked.statusCode, linked.body).toBe(201);
    }
  }, 180_000);

  afterAll(async () => {
    if (quotes.length > 0) {
      await sql(`update "quote_requests" set "base_quote_request_id" = null where "base_quote_request_id" in (${quotes.map(() => '?').join(',')})`, quotes);
    }
    for (const cookie of cookies) delete CUSTOMER_COOKIES[cookie];
    await teardownBackendServer(h);
  });

  describe('a derivation (T020)', () => {
    it('derivation first: the branch change waits for it, then sees the link and is refused', async () => {
      const base = await draft();
      const held = holdCommand(h, 'quote_request.create_on_behalf', { after: true });
      try {
        const deriving = derive(base);
        await held.atEnd;
        const changing = change(base);
        await waitUntilBlocked(h.em().fork(), BRANCH_CHANGE_WAITS);
        held.commit();
        const [derived, changed] = await Promise.all([deriving, changing]);
        expect(derived.statusCode, derived.body).toBe(201);
        expect(changed.statusCode, changed.body).toBe(409);
        expect(errorCode(changed)).toBe('RFQ_BASE_QUOTE_ORGANIZATION_FIXED');
        const id = (derived.json() as { data: { id: string } }).data.id;
        quotes.push(id);
        expect(await organizationOf(base)).toBe(ids.a);
        expect(await organizationOf(id)).toBe(ids.a);
      } finally {
        held.restore();
      }
      await expectLinkedPairsInOneOrganization(base);
    });

    it('branch change first: the derivation waits for it, then reads the new Organization and is refused', async () => {
      const base = await draft();
      const before = (await sql<{ n: number }>(`select count(*)::int as n from "quote_requests" where "base_quote_request_id" = ?`, [base]))[0]!.n;
      const held = holdCommand(h, 'quote_request.change_parties', { after: true });
      try {
        const changing = change(base);
        await held.atEnd;
        const deriving = derive(base);
        await waitUntilBlocked(h.em().fork(), CREATION_WAITS);
        held.commit();
        const [changed, derived] = await Promise.all([changing, deriving]);
        expect(changed.statusCode, changed.body).toBe(200);
        expect(derived.statusCode, derived.body).toBe(422);
        expect(errorCode(derived)).toBe('RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH');
        expect(await organizationOf(base)).toBe(ids.b);
        const after = (await sql<{ n: number }>(`select count(*)::int as n from "quote_requests" where "base_quote_request_id" = ?`, [base]))[0]!.n;
        expect(after).toBe(before);
      } finally {
        held.restore();
      }
      await expectLinkedPairsInOneOrganization(base);
    });
  });

  describe('Submit again (T019)', () => {
    /** A shared quote of `a1`, which they may resubmit. */
    async function sharedSource(): Promise<string> {
      const id = await draft();
      await shareQuoteRequestForTest(h.app, id);
      return id;
    }

    it('resubmit first: the branch change waits for it, then sees the link and is refused', async () => {
      const source = await sharedSource();
      const held = holdCommand(h, 'quote_request.resubmit', { before: true, after: true });
      try {
        const resubmitting = resubmit(source);
        await held.atStart;
        // Broken data, see the file's comment: the branch rule alone would refuse a shared quote.
        await markUnsharedForTest(h.em().fork(), source);
        held.start();
        await held.atEnd;
        const changing = change(source);
        await waitUntilBlocked(h.em().fork(), BRANCH_CHANGE_WAITS);
        held.commit();
        const [resubmitted, changed] = await Promise.all([resubmitting, changing]);
        expect(resubmitted.statusCode, resubmitted.body).toBe(201);
        expect(changed.statusCode, changed.body).toBe(409);
        expect(errorCode(changed)).toBe('RFQ_BASE_QUOTE_ORGANIZATION_FIXED');
        const id = (resubmitted.json() as { data: { id: string } }).data.id;
        quotes.push(id);
        expect(await sql(`select "base_quote_request_id" from "quote_requests" where "id" = ?`, [id])).toEqual([{ base_quote_request_id: source }]);
        expect(await organizationOf(source)).toBe(ids.a);
      } finally {
        held.restore();
      }
      await expectLinkedPairsInOneOrganization(source);
    });

    it('branch change first: the resubmit waits for it, then creates the request without a link', async () => {
      const source = await sharedSource();
      const resubmitHeld = holdCommand(h, 'quote_request.resubmit', { before: true });
      const changeHeld = holdCommand(h, 'quote_request.change_parties', { after: true });
      try {
        const resubmitting = resubmit(source);
        await resubmitHeld.atStart;
        await markUnsharedForTest(h.em().fork(), source);
        const changing = change(source);
        await changeHeld.atEnd;
        resubmitHeld.start();
        await waitUntilBlocked(h.em().fork(), CREATION_WAITS);
        changeHeld.commit();
        const [resubmitted, changed] = await Promise.all([resubmitting, changing]);
        expect(changed.statusCode, changed.body).toBe(200);
        expect(resubmitted.statusCode, resubmitted.body).toBe(201);
        const id = (resubmitted.json() as { data: { id: string } }).data.id;
        quotes.push(id);
        expect(await sql(`select "base_quote_request_id", "organization_id" from "quote_requests" where "id" = ?`, [id])).toEqual([
          { base_quote_request_id: null, organization_id: ids.a },
        ]);
        expect(await organizationOf(source)).toBe(ids.b);
      } finally {
        changeHeld.restore();
        resubmitHeld.restore();
      }
      await expectLinkedPairsInOneOrganization(source);
    });
  });
});
