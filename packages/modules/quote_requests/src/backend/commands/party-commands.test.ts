import { describe, expect, it, vi } from 'vitest';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { makeChangeQuoteRequestPartiesCommand, makeFillQuoteRequestPartiesCommand } from './party-commands.js';
import { recipientEligibility } from '../services/recipient-eligibility.js';

/**
 * `specs/199-quote-request-parties/` T028 — `quote_request.change_parties` (contracts/admin-api.md
 * §3, research R-06): it reads the facts the pure rules judge, refuses before writing, and writes
 * the row, one history entry and — for a contact change on a shared quote — the `prepared` record
 * for the new contact alone. P7 = A: an `Approved` quote's head-office contact hands over to a
 * branch member; nothing else changes after the customer's decision.
 */
const BRANCH = '00000000-0000-4000-8000-000000000001';
const OTHER_BRANCH = '00000000-0000-4000-8000-000000000011';
const ROOT = '00000000-0000-4000-8000-0000000000a0';
const LINKED = '00000000-0000-4000-8000-0000000000a5';
const QUOTE = '00000000-0000-4000-8000-000000000003';
const ADMIN = '00000000-0000-4000-8000-0000000000b1';
const CHANNEL = '00000000-0000-4000-8000-0000000000e1';
const BRANCH_MEMBER = '00000000-0000-4000-8000-0000000000c1';
const OTHER_MEMBER = '00000000-0000-4000-8000-0000000000c2';
const HEAD = '00000000-0000-4000-8000-0000000000c3';
const OTHER_HEAD = '00000000-0000-4000-8000-0000000000c4';
const OTHER_BRANCH_MEMBER = '00000000-0000-4000-8000-0000000000c5';
const DELETED_MEMBER = '00000000-0000-4000-8000-0000000000c6';
const LEFT_TREE = '00000000-0000-4000-8000-0000000000c7';

const ACCOUNTS: Record<string, { organizationId: string; subtreeRollupEnabled?: boolean; deletedAt?: Date }> = {
  [BRANCH_MEMBER]: { organizationId: BRANCH },
  [OTHER_MEMBER]: { organizationId: BRANCH },
  [HEAD]: { organizationId: ROOT, subtreeRollupEnabled: true },
  [OTHER_HEAD]: { organizationId: ROOT, subtreeRollupEnabled: true },
  [OTHER_BRANCH_MEMBER]: { organizationId: OTHER_BRANCH },
  [DELETED_MEMBER]: { organizationId: BRANCH, deletedAt: new Date('2026-12-01T00:00:00Z') } as never,
};

function rig(
  options: {
    quote?: Partial<QuoteRequest>;
    body?: Record<string, string>;
    canSee?: (organizationId: string) => boolean;
    channels?: Array<{ id: string; active: boolean }>;
    candidates?: string[];
    expectedVersion?: number | null;
    /** Whether the quote's assignee reaches an Organization (`assigneeEligibility`). */
    assigneeReaches?: (organizationId: string) => boolean;
    /** `specs/219-quote-base-document/` — what the chain read after the row lock answers. */
    chain?: { base: string | null; derived: boolean };
  } = {},
) {
  const quote = Object.assign(new QuoteRequest(), {
    id: QUOTE,
    organizationId: BRANCH,
    customerAccountId: BRANCH_MEMBER,
    salesChannelId: CHANNEL,
    status: 'Created from admin',
    sharedWithCustomer: false,
    payerOrganizationId: ROOT,
    payerFixedAt: null,
    currentRevisionNumber: 1,
    version: 3,
    ...(options.quote ?? {}),
  });
  const chainRead = vi.fn(async () => [options.chain ?? { base: null, derived: false }]);
  const em = {
    findOne: vi.fn(async () => quote),
    execute: vi.fn(async () => [{ version: quote.version }]),
    flush: vi.fn(async () => undefined),
    getConnection: () => ({ execute: chainRead }),
  };
  const entry = { id: 'evt', eventType: 'parties-changed', payload: {}, createdAt: new Date() };
  const deps = {
    quoteVisibility: { sees: async () => true },
    salesRepAssignment: { canSeeOrganization: vi.fn(async (_admin: string, organizationId: string) => options.canSee?.(organizationId) ?? true) },
    isPlatformAdmin: () => false,
    assigneeEligibility: vi.fn(async (_admin: string, organizationId: string) => options.assigneeReaches?.(organizationId) ?? true),
    channelMembership: {
      listChannelsForEntity: vi.fn(async () => options.channels ?? [{ id: CHANNEL, active: true }]),
    },
    eventService: { append: vi.fn(async (input: { eventType: string; payload: Record<string, unknown> }) => ({ ...entry, ...input })) },
    notificationService: { record: vi.fn(async (_em: unknown, _input: Record<string, unknown>) => 3) },
    revisionService: { byNumber: vi.fn(async () => ({ id: 'rev-1' })) },
    partyCandidates: {
      resolve: vi.fn(async (organizationId: string) => ({
        branch: { id: organizationId } as never,
        rootId: ROOT,
        candidates: (options.candidates ?? [ROOT, organizationId, LINKED]).map((id) => ({ organizationId: id, kind: 'linked' as const })),
        preset: null,
      })),
      // Fix round, blocker 1: read under the system scope, by the one rule, against ROOT.
      contactFacts: vi.fn(async (id: string, branchId: string) => {
        const known = ACCOUNTS[id];
        const account = known
          ? { id, deletedAt: null, anonymizedAt: null, blockedAt: null, subtreeRollupEnabled: false, ...known }
          : null;
        const eligibility = recipientEligibility(account as never, branchId, ROOT);
        return {
          eligibility,
          relation: eligibility === 'not_member' ? 'none' : account!.organizationId === branchId ? 'branch' : 'head_office',
        };
      }),
    },
  };
  const command = makeChangeQuoteRequestPartiesCommand(deps as never, {
    quoteRequestId: QUOTE,
    operator: { kind: 'admin', adminUserId: ADMIN, roleLabel: 'Sales representative' },
    expectedVersion: options.expectedVersion ?? null,
    body: (options.body ?? { customerAccountId: OTHER_MEMBER }) as never,
  });
  const ctx = { em, actor: { kind: 'admin', actorAdminUserId: ADMIN, impersonatedCustomerAccountId: null } } as never;
  return { quote, em, deps, command, ctx };
}

async function refusal(promise: Promise<unknown>): Promise<{ statusCode: number; code: string; details?: { code?: string } }> {
  try {
    await promise;
  } catch (error) {
    return error as never;
  }
  throw new Error('expected a refusal');
}

describe('quote_request.change_parties (contracts/admin-api.md §3)', () => {
  it('is the change_parties action on the quote', () => {
    const { command } = rig();
    expect(command).toMatchObject({ action: 'quote_request.change_parties', objectType: 'quote_request', objectId: QUOTE });
  });

  it('a contact change on a draft: the row, one parties-changed entry, the version, no prepared record', async () => {
    const r = rig();
    const out = await r.command.run(r.ctx);
    expect(r.quote.customerAccountId).toBe(OTHER_MEMBER);
    expect(r.quote.version).toBe(4);
    expect(r.deps.eventService.append).toHaveBeenCalledTimes(1);
    expect(r.deps.eventService.append.mock.calls[0]![0]).toMatchObject({
      eventType: 'parties-changed',
      payload: { type: 'parties-changed', contact: { before: BRANCH_MEMBER, after: OTHER_MEMBER } },
      actor: { adminUserId: ADMIN, roleLabel: 'Sales representative' },
      revisionId: 'rev-1',
    });
    expect(r.deps.notificationService.record).not.toHaveBeenCalled();
    // Issue #470 (`audit-state.md` §2) — the payer by id, the version and the names of what
    // changed; never the quote's own branch or contact.
    expect({ before: out.before, after: out.after }).toEqual({
      before: { payerOrganizationId: ROOT, version: 3 },
      after: { payerOrganizationId: ROOT, version: 4, changedFields: ['customerAccountId'] },
    });
  });

  it('a contact change on a shared quote records prepared for the new contact alone', async () => {
    const r = rig({ quote: { status: 'Pending', sharedWithCustomer: true } });
    await r.command.run(r.ctx);
    expect(r.deps.notificationService.record).toHaveBeenCalledTimes(1);
    expect(r.deps.notificationService.record.mock.calls[0]![1]).toMatchObject({
      change: 'prepared',
      contactOnly: true,
      actor: null,
      rfq: { customerAccountId: OTHER_MEMBER },
    });
  });

  it('a pure fill of an empty payer writes parties-filled and records nobody, in any status', async () => {
    const r = rig({
      quote: { status: 'Approved', sharedWithCustomer: true, payerOrganizationId: null, payerFixedAt: new Date() },
      body: { payerOrganizationId: LINKED },
    });
    await r.command.run(r.ctx);
    expect(r.quote.payerOrganizationId).toBe(LINKED);
    expect(r.deps.eventService.append.mock.calls[0]![0]).toMatchObject({
      eventType: 'parties-filled',
      payload: { type: 'parties-filled', payer: { before: null, after: LINKED } },
    });
    expect(r.deps.notificationService.record).not.toHaveBeenCalled();
  });

  it('a branch change on a draft moves the branch, judged on the new branch’s channel and candidates', async () => {
    const r = rig({ body: { organizationId: OTHER_BRANCH, customerAccountId: OTHER_BRANCH_MEMBER } });
    await r.command.run(r.ctx);
    expect(r.quote.organizationId).toBe(OTHER_BRANCH);
    expect(r.deps.partyCandidates.resolve).toHaveBeenCalledWith(OTHER_BRANCH, CHANNEL);
    expect(r.deps.channelMembership.listChannelsForEntity).toHaveBeenCalledWith('organization', OTHER_BRANCH);
  });

  it('a branch and contact change names both fields, sorted (#470)', async () => {
    const r = rig({ body: { organizationId: OTHER_BRANCH, customerAccountId: OTHER_BRANCH_MEMBER } });
    const out = await r.command.run(r.ctx);
    expect(out.after).toMatchObject({ changedFields: ['customerAccountId', 'organizationId'] });
    expect(out.before).not.toHaveProperty('changedFields');
    for (const state of [out.before, out.after]) {
      expect(state).not.toHaveProperty('organizationId');
      expect(state).not.toHaveProperty('customerAccountId');
    }
    expect(JSON.stringify([out.before, out.after])).not.toMatch(new RegExp(`${BRANCH}|${OTHER_BRANCH}|${BRANCH_MEMBER}|${OTHER_BRANCH_MEMBER}`));
  });

  it('219 — a branch change of a quote with a base, or with derived quotes, is refused after the row lock; nothing moves (T020)', async () => {
    for (const chain of [
      { base: OTHER_BRANCH, derived: false },
      { base: null, derived: true },
    ]) {
      const r = rig({ body: { organizationId: OTHER_BRANCH, customerAccountId: OTHER_BRANCH_MEMBER }, chain });
      expect(await refusal(r.command.run(r.ctx))).toMatchObject({ statusCode: 409, code: 'RFQ_BASE_QUOTE_ORGANIZATION_FIXED' });
      expect(r.quote.organizationId).toBe(BRANCH);
      expect(r.quote.version).toBe(3);
      // The row lock came first: the chain was read in a statement after it.
      expect(r.em.execute).toHaveBeenCalled();
    }
  });

  it('219 — a contact change of a linked quote passes; a quote the caller cannot see is 404, never the refusal (T020)', async () => {
    const contact = rig({ body: { customerAccountId: OTHER_MEMBER }, chain: { base: OTHER_BRANCH, derived: true } });
    await contact.command.run(contact.ctx);
    expect(contact.quote.customerAccountId).toBe(OTHER_MEMBER);
    const hidden = rig({
      body: { organizationId: OTHER_BRANCH, customerAccountId: OTHER_BRANCH_MEMBER },
      chain: { base: OTHER_BRANCH, derived: true },
      canSee: (id) => id !== BRANCH,
    });
    expect(await refusal(hidden.command.run(hidden.ctx))).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
  });

  it('a branch change whose assignee does not reach the new branch is refused RFQ_ASSIGNEE_NOT_ELIGIBLE (fix round item 8)', async () => {
    const r = rig({
      quote: { assignedAdminUserId: ADMIN },
      body: { organizationId: OTHER_BRANCH, customerAccountId: OTHER_BRANCH_MEMBER },
      assigneeReaches: (id) => id !== OTHER_BRANCH,
    });
    expect(await refusal(r.command.run(r.ctx))).toMatchObject({ statusCode: 422, code: 'RFQ_ASSIGNEE_NOT_ELIGIBLE' });
    expect(r.deps.assigneeEligibility).toHaveBeenCalledWith(ADMIN, OTHER_BRANCH);
    expect(r.quote.organizationId).toBe(BRANCH);
  });

  it('a contact change does not ask about the assignee', async () => {
    const r = rig({ quote: { assignedAdminUserId: ADMIN }, assigneeReaches: () => false });
    await r.command.run(r.ctx);
    expect(r.deps.assigneeEligibility).not.toHaveBeenCalled();
  });

  it('a branch the operator may not reach answers 404 and writes nothing', async () => {
    const r = rig({ body: { organizationId: OTHER_BRANCH }, canSee: (id) => id !== OTHER_BRANCH });
    expect(await refusal(r.command.run(r.ctx))).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
    expect(r.em.execute).not.toHaveBeenCalled();
  });

  it('a quote the operator may not reach answers 404 before anything else', async () => {
    const r = rig({ canSee: () => false });
    expect(await refusal(r.command.run(r.ctx))).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
    expect(r.deps.partyCandidates.resolve).not.toHaveBeenCalled();
  });

  it('a stale If-Match answers VERSION_CONFLICT', async () => {
    const r = rig({ expectedVersion: 2 });
    expect(await refusal(r.command.run(r.ctx))).toMatchObject({ statusCode: 409, code: 'VERSION_CONFLICT' });
  });

  it('a new branch off the quote’s channel is refused channel', async () => {
    const r = rig({ body: { organizationId: OTHER_BRANCH, customerAccountId: OTHER_BRANCH_MEMBER }, channels: [] });
    expect(await refusal(r.command.run(r.ctx))).toMatchObject({ statusCode: 409, details: { code: 'channel' } });
  });

  it('a body that names only what is stored writes nothing: no entry, no version', async () => {
    const r = rig({ body: { customerAccountId: BRANCH_MEMBER, organizationId: BRANCH } });
    const out = await r.command.run(r.ctx);
    // Fix round item 3: no audit row either, and nothing read past the version check.
    expect(out).toEqual({ result: r.quote, skipAudit: true });
    expect(r.deps.partyCandidates.resolve).not.toHaveBeenCalled();
    expect(r.deps.partyCandidates.contactFacts).not.toHaveBeenCalled();
    expect(r.quote.version).toBe(3);
    expect(r.deps.eventService.append).not.toHaveBeenCalled();
    expect(r.em.execute).not.toHaveBeenCalled();
  });

  describe('P7 = A — the Approved hand-over (owner decision 2026-12-02)', () => {
    const approved = { status: 'Approved' as const, sharedWithCustomer: true, payerFixedAt: new Date() };

    it('a head-office contact hands over to an eligible branch member: parties-changed, prepared, still Approved', async () => {
      const r = rig({ quote: { ...approved, customerAccountId: HEAD }, body: { customerAccountId: BRANCH_MEMBER } });
      await r.command.run(r.ctx);
      expect(r.quote.customerAccountId).toBe(BRANCH_MEMBER);
      expect(r.quote.status).toBe('Approved');
      expect(r.deps.eventService.append.mock.calls[0]![0]).toMatchObject({ eventType: 'parties-changed' });
      expect(r.deps.notificationService.record.mock.calls[0]![1]).toMatchObject({ change: 'prepared', contactOnly: true });
    });

    it.each([
      ['a branch member to another branch member', BRANCH_MEMBER, OTHER_MEMBER],
      ['a head-office contact to another head-office account', HEAD, OTHER_HEAD],
    ])('refuses %s (status)', async (_why, stored, next) => {
      const r = rig({ quote: { ...approved, customerAccountId: stored }, body: { customerAccountId: next } });
      expect(await refusal(r.command.run(r.ctx))).toMatchObject({ statusCode: 409, details: { code: 'status' } });
      expect(r.deps.eventService.append).not.toHaveBeenCalled();
    });

    // Decision D2 (checkpoint A): any stored contact that is not a branch member opens it. This
    // replaces the earlier fail-closed reading, where an account that could not be read counted as
    // a branch member: an account outside the tree (or unknown) is "left the tree".
    it.each([
      ['deleted', DELETED_MEMBER],
      ['who left the tree', LEFT_TREE],
    ] as const)('a stored contact %s hands over to an eligible branch member (D2)', async (_why, stored) => {
      const r = rig({ quote: { status: 'Approved', sharedWithCustomer: true, payerFixedAt: new Date(), customerAccountId: stored }, body: { customerAccountId: BRANCH_MEMBER } });
      const outcome = await r.command.run(r.ctx);
      expect(outcome.result.customerAccountId).toBe(BRANCH_MEMBER);
      expect(r.deps.eventService.append).toHaveBeenCalledTimes(1);
    });

    it('a deleted stored contact does not hand over to a head-office account (D2)', async () => {
      const r = rig({ quote: { status: 'Approved', sharedWithCustomer: true, payerFixedAt: new Date(), customerAccountId: DELETED_MEMBER }, body: { customerAccountId: HEAD } });
      expect(await refusal(r.command.run(r.ctx))).toMatchObject({ statusCode: 409, details: { code: 'status' } });
    });

    it.each(['Canceled', 'Expired', 'Completed'] as const)('refuses the hand-over on a %s quote', async (status) => {
      const r = rig({ quote: { ...approved, status, customerAccountId: HEAD }, body: { customerAccountId: BRANCH_MEMBER } });
      expect(await refusal(r.command.run(r.ctx))).toMatchObject({ statusCode: 409, details: { code: 'status' } });
    });

    it('refuses a hand-over that also changes the payer', async () => {
      const r = rig({ quote: { ...approved, customerAccountId: HEAD }, body: { customerAccountId: BRANCH_MEMBER, payerOrganizationId: LINKED } });
      expect(await refusal(r.command.run(r.ctx))).toMatchObject({ statusCode: 409 });
      expect(r.quote.customerAccountId).toBe(HEAD);
    });
  });
});

/**
 * T041 — `quote_request.fill_parties` (FR-013, data-model I-3): the empty payer of an existing
 * quote gets the branch's preset, by the system, with one `parties-filled` entry and no
 * notification; a set payer or a branch with no preset writes nothing.
 */
describe('quote_request.fill_parties (T041)', () => {
  function fillRig(options: { payer?: string | null; preset?: string | null; status?: string } = {}) {
    const quote = Object.assign(new QuoteRequest(), {
      id: QUOTE,
      organizationId: BRANCH,
      customerAccountId: BRANCH_MEMBER,
      salesChannelId: CHANNEL,
      status: options.status ?? 'Approved',
      sharedWithCustomer: true,
      payerOrganizationId: options.payer === undefined ? null : options.payer,
      payerFixedAt: null,
      currentRevisionNumber: 2,
      version: 5,
    });
    const em = {
      findOne: vi.fn(async () => quote),
      execute: vi.fn(async () => [{ version: quote.version }]),
      flush: vi.fn(async () => undefined),
    };
    const deps = {
      eventService: { append: vi.fn(async (input: Record<string, unknown>) => ({ id: 'evt', ...input })) },
      revisionService: { byNumber: vi.fn(async () => ({ id: 'rev-2' })) },
      partyCandidates: {
        resolve: vi.fn(async () => ({ branch: { id: BRANCH } as never, rootId: ROOT, candidates: [], preset: options.preset === undefined ? ROOT : options.preset })),
      },
    };
    const command = makeFillQuoteRequestPartiesCommand(deps as never, { quoteRequestId: QUOTE });
    const ctx = { em, actor: { kind: 'system' } } as never;
    return { quote, em, deps, command, ctx };
  }

  it('sets the preset, moves the version and records one system parties-filled entry', async () => {
    const r = fillRig();
    const outcome = await r.command.run(r.ctx);
    expect(outcome.result).toEqual({ quoteRequestId: QUOTE, payerOrganizationId: ROOT, skipped: null });
    expect(r.quote.payerOrganizationId).toBe(ROOT);
    expect(r.quote.version).toBe(6);
    expect(r.quote.customerAccountId).toBe(BRANCH_MEMBER);
    expect(r.quote.organizationId).toBe(BRANCH);
    expect(r.deps.partyCandidates.resolve).toHaveBeenCalledWith(BRANCH, CHANNEL);
    expect(r.deps.eventService.append).toHaveBeenCalledTimes(1);
    expect(r.deps.eventService.append.mock.calls[0]![0]).toMatchObject({
      quoteRequestId: QUOTE,
      eventType: 'parties-filled',
      actor: { roleLabel: 'System' },
      payload: { type: 'parties-filled', payer: { before: null, after: ROOT } },
      revisionId: 'rev-2',
    });
    expect(r.em.execute).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ before: { payerOrganizationId: null, version: 5 }, after: { payerOrganizationId: ROOT, version: 6 } });
    // Issue #470 (owner ruling) — and the name of what it filled.
    expect(outcome.after).toEqual({ payerOrganizationId: ROOT, version: 6, changedFields: ['payerOrganizationId'] });
    expect(outcome.before).toEqual({ payerOrganizationId: null, version: 5 });
  });

  it('a payer already set writes nothing and reads no candidates (idempotent)', async () => {
    const r = fillRig({ payer: LINKED });
    const outcome = await r.command.run(r.ctx);
    expect(outcome).toMatchObject({ result: { payerOrganizationId: null, skipped: 'payer_set' }, skipAudit: true });
    expect(r.deps.partyCandidates.resolve).not.toHaveBeenCalled();
    expect(r.deps.eventService.append).not.toHaveBeenCalled();
    expect(r.quote.version).toBe(5);
  });

  it('a branch that no longer exists leaves the payer empty, says so, and writes nothing (checkpoint A)', async () => {
    const r = fillRig();
    vi.mocked(r.deps.partyCandidates.resolve).mockResolvedValueOnce(null as never);
    const outcome = await r.command.run(r.ctx);
    expect(outcome).toMatchObject({ result: { payerOrganizationId: null, skipped: 'branch_not_found' }, skipAudit: true });
    expect(r.deps.eventService.append).not.toHaveBeenCalled();
  });

  it('a Superseded quote keeps its empty payer: no entry, no version, no audit row (spec 219, FR-057)', async () => {
    const r = fillRig({ status: 'Superseded' });
    const outcome = await r.command.run(r.ctx);
    expect(outcome).toMatchObject({ result: { payerOrganizationId: null, skipped: 'superseded' }, skipAudit: true });
    expect(r.quote.payerOrganizationId).toBeNull();
    expect(r.quote.version).toBe(5);
    expect(r.deps.eventService.append).not.toHaveBeenCalled();
    expect(r.em.execute).not.toHaveBeenCalled();
  });

  it('several payer links (no preset) leave the payer empty and write nothing', async () => {
    const r = fillRig({ preset: null });
    const outcome = await r.command.run(r.ctx);
    expect(outcome).toMatchObject({ result: { payerOrganizationId: null, skipped: 'several_payer_links' }, skipAudit: true });
    expect(r.quote.payerOrganizationId).toBeNull();
    expect(r.deps.eventService.append).not.toHaveBeenCalled();
    expect(r.em.execute).not.toHaveBeenCalled();
  });
});

