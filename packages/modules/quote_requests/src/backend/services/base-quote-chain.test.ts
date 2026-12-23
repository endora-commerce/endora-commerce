import { describe, expect, it, vi } from 'vitest';
import { RfqService } from './rfq-service.js';
import { RfqAdminService } from './rfq-admin-service.js';
import {
  RELATED_QUOTE_PAYLOAD_KEYS,
  readQuoteChain,
  readableQuotes,
  withReadableRelatedIds,
  type QuoteReader,
} from './base-quote-chain.js';

// The administrator's reach is the sales-rep assignment alone here: no tenant context, so no
// platform-wide scope (the rule itself is `adminCanSeeOrganization`'s, unchanged).
vi.mock('./admin-org-visibility.js', async (original) => ({
  ...(await original<typeof import('./admin-org-visibility.js')>()),
  adminCanSeeOrganization: async (
    scope: { canSeeOrganization: (adminUserId: string, organizationId: string) => Promise<boolean> },
    adminUserId: string | null | undefined,
    organizationId: string,
  ) => (adminUserId ? scope.canSeeOrganization(adminUserId, organizationId) : false),
}));

/**
 * `specs/219-quote-base-document/` T009 (contracts/customer-api.md §4, research R-05) — which
 * related quote a reader is shown. The rule is the reader's own detail route's: the batch forms
 * of `findVisibleForCustomer` (the detail page's variant, `contactAcrossSubtree`, unshared quotes
 * excluded) and of `findVisibleForAdmin`. An unreadable quote is silence for a customer, and only
 * a flag for an administrator.
 */

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HQ = id(1);
const BRANCH = id(2);
const OTHER_ORG = id(3);
const VIEWER_ROLE = id(10);
const MEMBER_ROLE = id(11);
const HQ_CONTACT = id(20);
const MEMBER = id(21);
const COLLEAGUE = id(22);
const ADMIN = id(30);

interface Row {
  id: string;
  businessId: string;
  status: string;
  organizationId: string;
  customerAccountId: string;
  sharedWithCustomer: boolean;
  baseQuoteRequestId: string | null;
  createdAt: Date;
}

let counter = 100;
function quote(over: Partial<Row> = {}): Row {
  counter += 1;
  return {
    id: id(counter),
    businessId: `Q-${counter}`,
    status: 'Pending',
    organizationId: BRANCH,
    customerAccountId: MEMBER,
    sharedWithCustomer: true,
    baseQuoteRequestId: null,
    createdAt: new Date(Date.UTC(2026, 11, 1, 0, counter)),
    ...over,
  };
}

/** An entity manager over `rows`, counting its reads. */
function fakeEm(rows: Row[]) {
  const reads: string[] = [];
  const em = {
    reads,
    getConnection: () => ({
      async execute(_sql: string, params: [string]) {
        reads.push('execute');
        return rows
          .filter((row) => row.baseQuoteRequestId === params[0])
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map((row) => ({ id: row.id }));
      },
    }),
    async find(_entity: unknown, where: Record<string, unknown>) {
      reads.push('find');
      const ids = (where['id'] as { $in: string[] }).$in;
      return rows.filter((row) => ids.includes(row.id));
    },
    async findOne(_entity: unknown, where: { id: string }) {
      reads.push('findOne');
      return rows.find((row) => row.id === where.id) ?? null;
    },
  };
  return em;
}

function customerService(rollup = true) {
  const accounts: Record<string, { id: string; organizationId: string; organizationRoleId: string; subtreeRollupEnabled: boolean }> = {
    [HQ_CONTACT]: { id: HQ_CONTACT, organizationId: HQ, organizationRoleId: MEMBER_ROLE, subtreeRollupEnabled: rollup },
    [MEMBER]: { id: MEMBER, organizationId: BRANCH, organizationRoleId: MEMBER_ROLE, subtreeRollupEnabled: false },
    [COLLEAGUE]: { id: COLLEAGUE, organizationId: BRANCH, organizationRoleId: VIEWER_ROLE, subtreeRollupEnabled: false },
  };
  const lookups = { findById: 0, findInOrganization: 0, rootOf: 0, viewerRoles: 0 };
  const service = new RfqService({
    customerAccounts: {
      findById: async (accountId: string) => {
        lookups.findById += 1;
        return { ...accounts[accountId]!, deletedAt: null, anonymizedAt: null, blockedAt: null };
      },
      findInOrganization: async (accountId: string) => {
        lookups.findInOrganization += 1;
        return accounts[accountId] ?? null;
      },
    },
    partyCandidates: {
      rootOf: async (organizationId: string) => {
        lookups.rootOf += 1;
        return organizationId === BRANCH ? HQ : organizationId;
      },
    },
    orgWideViewerRoleIds: async () => {
      lookups.viewerRoles += 1;
      return [VIEWER_ROLE];
    },
  } as never);
  return { service, lookups };
}

const asCustomer = (accountId: string, organizationId: string, rollup = true): QuoteReader =>
  customerService(rollup).service.customerReader({ customerAccountId: accountId, organizationId });

function adminReader(reach: readonly string[]): QuoteReader {
  const service = new RfqAdminService({
    salesRepAssignment: { canSeeOrganization: async (_admin: string, organizationId: string) => reach.includes(organizationId) },
    // `quote_requests.visibility` narrows nothing here: the subject is the reach (the setting's own
    // case is the integration test base-quote-admin-visibility).
    quoteVisibility: { current: async () => null, sees: async () => true },
  } as never);
  return service.adminReader({ adminUserId: ADMIN } as never);
}

const related = (row: Row) => ({ id: row.id, businessId: row.businessId, status: row.status });

describe('readQuoteChain — what each reader is shown (customer-api.md §4)', () => {
  it('B unshared: nothing on A for a customer; B in the list for an administrator, A on B', async () => {
    const a = quote({ customerAccountId: MEMBER });
    const b = quote({ customerAccountId: MEMBER, baseQuoteRequestId: a.id, sharedWithCustomer: false, status: 'Created from admin' });
    const em = fakeEm([a, b]);
    expect(await readQuoteChain(em as never, asCustomer(MEMBER, BRANCH), a as never)).toEqual({
      baseQuote: null,
      baseQuoteOutOfReach: false,
      derivedQuotes: [],
      derivedQuotesOutOfReach: false,
    });
    const admin = adminReader([BRANCH]);
    expect((await readQuoteChain(em as never, admin, a as never)).derivedQuotes).toEqual([related(b)]);
    expect((await readQuoteChain(em as never, admin, b as never)).baseQuote).toEqual(related(a));
  });

  it('B shared, both readable: each names the other, for the customer and the administrator', async () => {
    const a = quote();
    const b = quote({ baseQuoteRequestId: a.id });
    const em = fakeEm([a, b]);
    for (const reader of [asCustomer(MEMBER, BRANCH), adminReader([BRANCH])]) {
      expect((await readQuoteChain(em as never, reader, a as never)).derivedQuotes).toEqual([related(b)]);
      expect((await readQuoteChain(em as never, reader, b as never)).baseQuote).toEqual(related(a));
    }
  });

  it('A not readable: a customer on B gets nothing; an administrator gets the flag, never the quote', async () => {
    const a = quote({ customerAccountId: COLLEAGUE });
    const b = quote({ baseQuoteRequestId: a.id, customerAccountId: MEMBER });
    const em = fakeEm([a, b]);
    expect(await readQuoteChain(em as never, asCustomer(MEMBER, BRANCH), b as never)).toEqual({
      baseQuote: null,
      baseQuoteOutOfReach: false,
      derivedQuotes: [],
      derivedQuotesOutOfReach: false,
    });
    // Broken data only: a base moved to an Organization out of the administrator's reach.
    const moved = { ...a, organizationId: OTHER_ORG };
    expect(await readQuoteChain(fakeEm([moved, b]) as never, adminReader([BRANCH]), b as never)).toEqual({
      baseQuote: null,
      baseQuoteOutOfReach: true,
      derivedQuotes: [],
      derivedQuotesOutOfReach: false,
    });
  });

  it('B not readable: a customer on A gets nothing; an administrator gets the flag, never a count', async () => {
    const a = quote({ customerAccountId: MEMBER });
    const b1 = quote({ baseQuoteRequestId: a.id, customerAccountId: COLLEAGUE });
    const b2 = quote({ baseQuoteRequestId: a.id, customerAccountId: COLLEAGUE });
    expect((await readQuoteChain(fakeEm([a, b1, b2]) as never, asCustomer(MEMBER, BRANCH), a as never)).derivedQuotes).toEqual([]);
    const moved = [b1, b2].map((row) => ({ ...row, organizationId: OTHER_ORG }));
    const chain = await readQuoteChain(fakeEm([a, ...moved]) as never, adminReader([BRANCH]), a as never);
    expect(chain).toEqual({ baseQuote: null, baseQuoteOutOfReach: false, derivedQuotes: [], derivedQuotesOutOfReach: true });
  });

  it('A never shared, closed by B: the customer on B gets nothing of it; the administrator sees both', async () => {
    const a = quote({ sharedWithCustomer: false, status: 'Superseded' });
    const b = quote({ baseQuoteRequestId: a.id });
    const em = fakeEm([a, b]);
    expect((await readQuoteChain(em as never, asCustomer(MEMBER, BRANCH), b as never)).baseQuote).toBeNull();
    expect((await readQuoteChain(em as never, adminReader([BRANCH]), b as never)).baseQuote).toEqual(related(a));
    expect((await readQuoteChain(em as never, adminReader([BRANCH]), a as never)).derivedQuotes).toEqual([related(b)]);
  });

  it('B cancelled while unshared: nothing for the customer; the administrator sees it Canceled', async () => {
    const a = quote();
    const b = quote({ baseQuoteRequestId: a.id, sharedWithCustomer: false, status: 'Canceled' });
    const em = fakeEm([a, b]);
    expect((await readQuoteChain(em as never, asCustomer(MEMBER, BRANCH), a as never)).derivedQuotes).toEqual([]);
    expect((await readQuoteChain(em as never, adminReader([BRANCH]), a as never)).derivedQuotes).toEqual([related(b)]);
  });

  it('derived quotes come newest first', async () => {
    const a = quote();
    const older = quote({ baseQuoteRequestId: a.id });
    const newer = quote({ baseQuoteRequestId: a.id });
    const chain = await readQuoteChain(fakeEm([a, older, newer]) as never, adminReader([BRANCH]), a as never);
    expect(chain.derivedQuotes.map((row) => row.id)).toEqual([newer.id, older.id]);
  });
});

describe('readQuoteChain — the customer readers of the detail page', () => {
  it('a head-office contact with roll-up sees the links of every quote they can open', async () => {
    const a = quote({ customerAccountId: HQ_CONTACT });
    const b = quote({ customerAccountId: HQ_CONTACT, baseQuoteRequestId: a.id });
    const unshared = quote({ customerAccountId: HQ_CONTACT, baseQuoteRequestId: a.id, sharedWithCustomer: false });
    const em = fakeEm([a, b, unshared]);
    const reader = asCustomer(HQ_CONTACT, HQ);
    expect((await readQuoteChain(em as never, reader, a as never)).derivedQuotes).toEqual([related(b)]);
    expect((await readQuoteChain(em as never, reader, b as never)).baseQuote).toEqual(related(a));
  });

  it('the same contact after losing roll-up is shown none of them', async () => {
    const a = quote({ customerAccountId: HQ_CONTACT });
    const b = quote({ customerAccountId: HQ_CONTACT, baseQuoteRequestId: a.id });
    const em = fakeEm([a, b]);
    const reader = asCustomer(HQ_CONTACT, HQ, false);
    expect((await readQuoteChain(em as never, reader, a as never)).derivedQuotes).toEqual([]);
    expect((await readQuoteChain(em as never, reader, b as never)).baseQuote).toBeNull();
  });

  it('an account limited to its own quotes is shown only its own; a viewer of the Organization all shared ones', async () => {
    const a = quote({ customerAccountId: COLLEAGUE });
    const mine = quote({ customerAccountId: MEMBER, baseQuoteRequestId: a.id });
    const theirs = quote({ customerAccountId: COLLEAGUE, baseQuoteRequestId: a.id });
    const em = fakeEm([a, mine, theirs]);
    expect((await readQuoteChain(em as never, asCustomer(MEMBER, BRANCH), a as never)).derivedQuotes).toEqual([related(mine)]);
    expect((await readQuoteChain(em as never, asCustomer(MEMBER, BRANCH), mine as never)).baseQuote).toBeNull();
    expect((await readQuoteChain(em as never, asCustomer(COLLEAGUE, BRANCH), a as never)).derivedQuotes).toEqual([
      related(theirs),
      related(mine),
    ]);
  });
});

describe('batch reads', () => {
  it('ten derived quotes cost the same reads as one, for a customer and an administrator', async () => {
    const readsFor = async (count: number, reader: () => { reader: QuoteReader; lookups?: Record<string, number> }) => {
      const a = quote({ customerAccountId: COLLEAGUE });
      const derived = Array.from({ length: count }, () => quote({ baseQuoteRequestId: a.id, customerAccountId: MEMBER }));
      const em = fakeEm([a, ...derived]);
      const subject = reader();
      await readQuoteChain(em as never, subject.reader, a as never);
      return { reads: em.reads.length, lookups: subject.lookups };
    };
    const customer = () => {
      const { service, lookups } = customerService();
      return { reader: service.customerReader({ customerAccountId: MEMBER, organizationId: BRANCH }), lookups };
    };
    expect(await readsFor(10, customer)).toEqual(await readsFor(1, customer));
    const admin = () => ({ reader: adminReader([BRANCH]) });
    expect(await readsFor(10, admin)).toEqual(await readsFor(1, admin));
  });

  it('readableQuotes answers the readable ones among any ids, in one read; a malformed id reads as none', async () => {
    const a = quote({ customerAccountId: MEMBER });
    const b = quote({ customerAccountId: COLLEAGUE });
    const em = fakeEm([a, b]);
    const readable = await readableQuotes(em as never, asCustomer(MEMBER, BRANCH), [a.id, b.id, 'not-a-uuid', id(999)]);
    expect([...readable.keys()]).toEqual([a.id]);
    expect(readable.get(a.id)).toEqual(related(a));
    expect(em.reads).toEqual(['find']);
    expect((await readableQuotes(em as never, asCustomer(MEMBER, BRANCH), [])).size).toBe(0);
    expect(em.reads).toEqual(['find']);
  });

  describe('withReadableRelatedIds', () => {
    const READABLE = id(501);
    const UNREADABLE = id(502);
    const readable = new Map([[READABLE, { id: READABLE, businessId: 'RFQ-501', status: 'Pending' as const }]]);

    it('leaves out each related-quote key whose quote the reader may not open, and keeps the readable ones', () => {
      for (const key of RELATED_QUOTE_PAYLOAD_KEYS) {
        expect(withReadableRelatedIds({ type: 'created', [key]: UNREADABLE }, readable)).toEqual({ type: 'created' });
        expect(withReadableRelatedIds({ type: 'created', [key]: READABLE }, readable)).toEqual({ type: 'created', [key]: READABLE });
      }
    });

    it('judges every key on its own: one readable and one unreadable id in one payload', () => {
      expect(
        withReadableRelatedIds({ type: 're-submitted', sourceRfqId: READABLE, newRfqId: UNREADABLE, baseRfqId: UNREADABLE, supersededByRfqId: READABLE }, readable),
      ).toEqual({ type: 're-submitted', sourceRfqId: READABLE, supersededByRfqId: READABLE });
    });

    it('reads an id case-insensitively, and leaves out one that is malformed or not a string', () => {
      expect(withReadableRelatedIds({ sourceRfqId: READABLE.toUpperCase() }, readable)).toEqual({ sourceRfqId: READABLE.toUpperCase() });
      expect(withReadableRelatedIds({ sourceRfqId: 'not-a-uuid', newRfqId: 42, baseRfqId: null, supersededByRfqId: { id: READABLE } }, readable)).toEqual({});
    });

    it('touches no other key, never adds a key, and does not change the stored payload', () => {
      const stored = { type: 'created', orderId: UNREADABLE, note: 'kept', sourceRfqId: UNREADABLE };
      const out = withReadableRelatedIds(stored, readable);
      expect(out).toEqual({ type: 'created', orderId: UNREADABLE, note: 'kept' });
      expect(stored).toEqual({ type: 'created', orderId: UNREADABLE, note: 'kept', sourceRfqId: UNREADABLE });
      expect(withReadableRelatedIds({ type: 'created' }, new Map())).toEqual({ type: 'created' });
    });

    it('an empty readable set leaves out every related key', () => {
      const all = Object.fromEntries(RELATED_QUOTE_PAYLOAD_KEYS.map((key) => [key, READABLE]));
      expect(withReadableRelatedIds({ type: 'superseded', ...all }, new Map())).toEqual({ type: 'superseded' });
    });
  });
});
