import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { HandoverJournalEntry } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import type { QuoteRequestAdminCommandDeps, QuoteRequestOperator } from './quote-request-admin-commands.js';
import { makeReassignQuoteRequestCommand, type ReassignQuoteRequestInput } from './reassign-quote-request-command.js';

/**
 * `specs/228-bulk-owner-reassignment/` T012 (research R-10) — the Command a selection action and a
 * hand-over move one quote with, through the real `CommandBus` over an in-memory EntityManager. Its
 * decisions are taken on the row as the lock reads it; what the database adds (the lock itself, two
 * writers racing) is `backend/test/integration/quote_requests/bulk-assign.test.ts`.
 */

const ACTOR = '00000000-0000-4000-8000-0000000228a1';
const A = '00000000-0000-4000-8000-0000000228a2';
const B = '00000000-0000-4000-8000-0000000228b1';
const C = '00000000-0000-4000-8000-0000000228c1';
const ORG = randomUUID();
const OPERATION = randomUUID();
const OPERATOR: QuoteRequestOperator = { kind: 'admin', adminUserId: ACTOR, roleLabel: 'Platform administrator' };

type Row = Record<string, unknown>;

/** One table of quotes; `execute` is the row lock, answering the row as it is stored. */
class FakeEm {
  readonly rows: QuoteRequest[] = [];
  /** How many writes another transaction committed between the read and the lock. */
  drift = 0;
  async findOne(_entity: unknown, where: Row): Promise<QuoteRequest | null> {
    return this.rows.find((row) => row.id === where['id']) ?? null;
  }
  async execute(_sql: string, [id]: [string]): Promise<Row[]> {
    const row = this.rows.find((r) => r.id === id);
    return row ? [{ version: row.version + this.drift, status: row.status, assigned_admin_user_id: row.assignedAdminUserId ?? null }] : [];
  }
  async flush(): Promise<void> {}
  async transactional<T>(fn: (em: FakeEm) => Promise<T>): Promise<T> {
    return fn(this);
  }
  fork(): this {
    return this;
  }
}

function harness() {
  const em = new FakeEm();
  const entries: RecordAuditInput[] = [];
  const audit = { recordWithin: (_em: unknown, input: RecordAuditInput) => entries.push(structuredClone(input)) };
  const emitted: Array<{ name: string; payload: Record<string, unknown> }> = [];
  const events = {
    run: async <T>(fn: () => Promise<T>) => fn(),
    emit: (name: string, payload: Record<string, unknown>) => emitted.push({ name, payload }),
  };
  const commandBus = new CommandBus({ em } as never, audit as never, events as never);
  const deps = {
    quoteVisibility: { sees: async () => true },
    salesRepAssignment: { canSeeOrganization: async () => false },
    // C reaches no customer; everybody else reaches every one.
    assigneeEligibility: vi.fn(async (adminUserId: string) => adminUserId !== C),
    isPlatformAdmin: () => true,
  } as unknown as QuoteRequestAdminCommandDeps;
  const journal = vi.fn(async (_em: unknown, _entry: HandoverJournalEntry) => {});
  const seed = (extra: Partial<QuoteRequest> = {}) => {
    const quote = Object.assign(new QuoteRequest(), {
      id: randomUUID(),
      organizationId: ORG,
      status: 'Pending',
      version: 3,
      assignedAdminUserId: A,
      createdByAdminUserId: A,
      ...extra,
    } as Partial<QuoteRequest>);
    em.rows.push(quote);
    return quote;
  };
  const reassign = (quote: QuoteRequest, input: Partial<ReassignQuoteRequestInput> = {}) =>
    withSystemScopeActingFor(ACTOR, 'reassign command test', () =>
      commandBus.run(
        makeReassignQuoteRequestCommand(deps, {
          operator: OPERATOR,
          quoteRequestId: quote.id,
          toAdminUserId: B,
          operationId: OPERATION,
          expectedAdminUserId: A,
          journal,
          ...input,
        }),
      ),
    );
  return { em, entries, emitted, deps, journal, seed, reassign };
}

describe('quote_request.assign as a reassignment (R-10)', () => {
  it('moves a quote held as expected: one version, one entry with the operation id, rfq.assigned.v1, one journal call', async () => {
    const h = harness();
    const quote = h.seed();

    const answer = await h.reassign(quote);

    expect(answer).toEqual({ outcome: 'moved', previousAdminUserId: A });
    expect(quote).toMatchObject({ assignedAdminUserId: B, version: 4, createdByAdminUserId: A });
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'quote_request.assign',
      objectId: quote.id,
      stateBefore: { assignedAdminUserId: A },
      stateAfter: { assignedAdminUserId: B, operationId: OPERATION },
    });
    expect(h.emitted).toEqual([
      {
        name: 'rfq.assigned.v1',
        payload: expect.objectContaining({ rfqId: quote.id, assignedAdminUserId: B, previousAdminUserId: A }),
      },
    ]);
    expect(h.journal).toHaveBeenCalledTimes(1);
    expect(h.journal).toHaveBeenCalledWith(h.em, { recordId: quote.id, restore: { wasClosed: false, previousHolder: A } });
  });

  it.each([
    ['nobody holds it and nobody was expected', { assignedAdminUserId: null }, { expectedAdminUserId: null }],
    ['nobody holds it and the caller accepts that', { assignedAdminUserId: null }, { orUnassigned: true }],
  ])('gives the quote to the recipient when %s', async (_label, held, input) => {
    const h = harness();
    const quote = h.seed(held);

    const answer = await h.reassign(quote, input);

    expect(answer).toEqual({ outcome: 'moved', previousAdminUserId: null });
    expect(quote).toMatchObject({ assignedAdminUserId: B, version: 4 });
  });

  it('hands the journal a closed quote as closed, so a return can tell it was', async () => {
    const h = harness();
    const quote = h.seed({ status: 'Completed' });

    expect(await h.reassign(quote)).toEqual({ outcome: 'moved', previousAdminUserId: A });
    expect(h.journal).toHaveBeenCalledWith(h.em, { recordId: quote.id, restore: { wasClosed: true, previousHolder: A } });
  });

  it('writes nothing when it changed between the read and the lock, though the expected person still holds it', async () => {
    const h = harness();
    const quote = h.seed();
    h.em.drift = 1;

    expect(await h.reassign(quote)).toEqual({ outcome: 'skipped', reason: 'no_longer_held' });
    expect(quote).toMatchObject({ assignedAdminUserId: A, version: 3 });
    expect(h.entries).toEqual([]);
    expect(h.journal).not.toHaveBeenCalled();
  });

  it.each([
    ['the recipient already holds it', { assignedAdminUserId: B }, {}, { outcome: 'unchanged' }],
    ['another person holds it than the one expected', { assignedAdminUserId: C }, {}, { outcome: 'skipped', reason: 'no_longer_held' }],
    ['nobody holds it and somebody was expected', { assignedAdminUserId: null }, {}, { outcome: 'skipped', reason: 'no_longer_held' }],
    ['it closed and an open one was required', { status: 'Completed' }, { requireOpen: true }, { outcome: 'skipped', reason: 'no_longer_held' }],
    ['the recipient cannot reach its customer', {}, { toAdminUserId: C }, { outcome: 'skipped', reason: 'recipient_no_customer_access' }],
  ] as const)('writes nothing when %s', async (_label, held, input, expected) => {
    const h = harness();
    const quote = h.seed(held as Partial<QuoteRequest>);
    const before = { assignedAdminUserId: quote.assignedAdminUserId, version: quote.version };

    const answer = await h.reassign(quote, input);

    expect(answer).toMatchObject(expected);
    expect(quote).toMatchObject(before);
    expect(h.entries).toEqual([]);
    expect(h.emitted).toEqual([]);
    expect(h.journal).not.toHaveBeenCalled();
  });

  it('answers a quote the actor may not see as an unknown one, before reading its holder', async () => {
    const h = harness();
    const hidden = h.seed();
    (h.deps as unknown as { quoteVisibility: { sees: () => Promise<boolean> } }).quoteVisibility.sees = async () => false;

    await expect(h.reassign(hidden)).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
    await expect(h.reassign({ id: randomUUID() } as QuoteRequest)).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
    expect(h.deps.assigneeEligibility).not.toHaveBeenCalled();
  });
});
