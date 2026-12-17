import { describe, expect, it, vi } from 'vitest';
import { QUOTE_REQUEST_HOOKABLE_ACTIONS } from '@endora-commerce/contracts';
import { expectHookableCommand } from '@endora-commerce/test-kit/command-hooks';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { makeShareQuoteRequestCommand } from './share-command.js';
import { recipientEligibility } from '../services/recipient-eligibility.js';

/**
 * `specs/192-quote-request-draft-share/` T023 — the share Command
 * (`contracts/admin-api.md` §1): its identity is the hookable action's, its
 * refusals come in the contract's order and write nothing, and a share
 * answers the hook data and list-1 audit state of `data-model.md` §5.
 */
const ORG = '00000000-0000-4000-8000-000000000001';
const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const ADMIN = '00000000-0000-4000-8000-0000000000b1';
const QUOTE = '00000000-0000-4000-8000-000000000003';
const ROOT = '00000000-0000-4000-8000-0000000000a0';
const STALE_PAYER = '00000000-0000-4000-8000-0000000000c9';
const NOW = new Date('2026-11-24T12:00:00.000Z');
/** The base quote A; a lower id than the derived quote's, so the locked rows come A first. */
const BASE = '00000000-0000-4000-8000-000000000000';
const OTHER_ORG = '00000000-0000-4000-8000-0000000000ef';

function rig(
  options: {
    quote?: Partial<QuoteRequest> | null;
    canSee?: boolean;
    lines?: Array<{ agreedUnitPrice: string | null }>;
    account?: Record<string, unknown> | null;
    expectedVersion?: number | null;
    /** `specs/213-quote-base-document/` — the base quote A's row, as the share's locked read sees it. */
    base?: { status: string; organizationId?: string } | null;
    /** The choice as the share's first, plain read saw it, when it differs from the locked row's. */
    choiceAtStart?: 'close' | 'keep_open' | null;
    orderExists?: boolean;
    confirmedBaseQuoteStatus?: string;
  } = {},
) {
  const quote =
    options.quote === null
      ? null
      : Object.assign(new QuoteRequest(), {
          id: QUOTE,
          organizationId: ORG,
          customerAccountId: CUSTOMER,
          salesChannelId: null,
          status: 'Created from admin',
          sharedWithCustomer: false,
          shareValidityDays: 14,
          // `specs/199-quote-request-parties/` — the branch's root pays, as the preset made it.
          payerOrganizationId: ROOT,
          payerFixedAt: null,
          currentRevisionNumber: 1,
          version: 3,
          ...(options.quote ?? {}),
        });
  const lines = (options.lines ?? [{ agreedUnitPrice: '5.0000' }]).map((line, index) => ({
    id: `line-${index}`,
    productName: `Product ${index}`,
    variantLabel: null,
    groupId: null,
    position: index,
    createdAt: NOW,
    ...line,
  }));
  const baseRow =
    options.base && quote
      ? { id: BASE, organization_id: options.base.organizationId ?? ORG, status: options.base.status, base_quote_request_id: null, base_quote_on_share: null }
      : null;
  const statements: string[] = [];
  const quoteRow = () =>
    quote
      ? {
          id: QUOTE,
          organization_id: quote.organizationId,
          status: quote.status,
          base_quote_request_id: quote.baseQuoteRequestId ?? null,
          base_quote_on_share: quote.baseQuoteOnShare ?? null,
        }
      : null;
  const em = {
    // The plain read of B (step 1), then both rows `for update` in id order (step 3).
    execute: vi.fn(async (sql: string) => {
      statements.push(sql);
      const b = quoteRow();
      if (!/for update/.test(sql)) {
        return b ? [{ ...b, base_quote_on_share: options.choiceAtStart !== undefined ? options.choiceAtStart : b.base_quote_on_share }] : [];
      }
      return [b, baseRow].filter((row) => row !== null).sort((x, y) => x!.id.localeCompare(y!.id));
    }),
    findOne: vi.fn(async () => quote),
    find: vi.fn(async (entity: { name?: string }) => (String(entity?.name ?? '').includes('Group') ? [] : lines)),
    flush: vi.fn(async () => undefined),
  };
  const sharedEvent = { id: 'evt', eventType: 'shared', payload: {}, createdAt: NOW };
  const deps = {
    salesRepScope: { canSeeOrganization: vi.fn(async () => options.canSee ?? true) },
    isPlatformAdmin: () => false,
    eventService: { append: vi.fn(async () => sharedEvent) },
    notificationService: { record: vi.fn(async () => 3) },
    revisionService: { byNumber: vi.fn(async () => ({ id: 'rev-1' })) },
    // `specs/199-quote-request-parties/` — the quote's Organization is a branch under ROOT.
    partyCandidates: {
      resolve: vi.fn(async () => ({
        branch: { id: ORG } as never,
        rootId: ROOT,
        candidates: [
          { organizationId: ROOT, kind: 'root' as const },
          { organizationId: ORG, kind: 'self' as const },
        ],
        preset: ROOT,
      })),
      // Fix round, blocker 1: the contact is read under the system scope, by the one rule.
      contactFacts: vi.fn(async () => {
        const account =
          options.account === null
            ? null
            : { id: CUSTOMER, organizationId: ORG, deletedAt: null, anonymizedAt: null, blockedAt: null, subtreeRollupEnabled: false, ...(options.account ?? {}) };
        const eligibility = recipientEligibility(account as never, ORG, ROOT);
        return { eligibility, relation: eligibility === 'not_member' ? 'none' : account!.organizationId === ORG ? 'branch' : 'head_office' };
      }),
    },
    now: () => NOW,
    orderQuoteSource: { lockForSupersession: vi.fn(async () => ({ orderExists: options.orderExists ?? false })) },
    log: { warn: vi.fn() },
  };
  const command = makeShareQuoteRequestCommand(
    {
      quoteRequestId: QUOTE,
      expectedVersion: options.expectedVersion ?? null,
      roleLabel: 'Sales representative',
      ...(options.confirmedBaseQuoteStatus ? { confirmedBaseQuoteStatus: options.confirmedBaseQuoteStatus as never } : {}),
    },
    deps as never,
  );
  /** The child Commands the share ran, by action. */
  const children: Array<{ action: string; objectId: string }> = [];
  const run = vi.fn(async (child: { action: string; objectId: string }) => {
    children.push({ action: child.action, objectId: child.objectId });
    return undefined;
  });
  const ctx = { em, run, actor: { kind: 'admin', actorAdminUserId: ADMIN, impersonatedCustomerAccountId: null } } as never;
  return { quote, em, deps, command, ctx, children, statements };
}

async function refusal(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    return error as Record<string, unknown>;
  }
  throw new Error('expected a refusal');
}

describe('quote_request.share (contracts/admin-api.md §1)', () => {
  it('is the hookable action, on the quote, and supplies its hook data (contracts/share-hook.md §5)', () => {
    const { command, quote } = rig();
    expectHookableCommand(command, QUOTE_REQUEST_HOOKABLE_ACTIONS.share, { result: { quote: quote! } });
    expect(command).toMatchObject({
      action: QUOTE_REQUEST_HOOKABLE_ACTIONS.share.action,
      objectType: QUOTE_REQUEST_HOOKABLE_ACTIONS.share.objectType,
      objectId: QUOTE,
    });
  });

  it('reads the row for update, shares it and answers the hook data and list-1 audit state', async () => {
    const { command, ctx, em, deps, quote } = rig();
    const outcome = await command.run(ctx);
    expect(em.findOne).toHaveBeenCalledWith(QuoteRequest, { id: QUOTE }, expect.objectContaining({ lockMode: expect.anything() }));
    const expiresAt = '2026-12-08T12:00:00.000Z';
    expect(outcome.before).toEqual({ sharedWithCustomer: false, expiresAt: null, version: 3 });
    expect(outcome.after).toEqual({ sharedWithCustomer: true, expiresAt, version: 4 });
    expect(quote).toMatchObject({ sharedWithCustomer: true, sharedByAdminUserId: ADMIN, payerFixedAt: NOW });
    expect(deps.notificationService.record).toHaveBeenCalledTimes(1);
    expect(command.hookData!(outcome.result)).toEqual({
      quoteRequestId: QUOTE,
      organizationId: ORG,
      customerAccountId: CUSTOMER,
      salesChannelId: null,
      currentRevisionNumber: 1,
      expiresAt,
    });
  });

  it('records the validity date the draft carried before the share in the audit `before`', async () => {
    const stale = new Date('2026-11-01T00:00:00.000Z');
    const { command, ctx } = rig({ quote: { expiresAt: stale } });
    const outcome = await command.run(ctx);
    expect(outcome.before).toEqual({ sharedWithCustomer: false, expiresAt: stale.toISOString(), version: 3 });
    expect(outcome.after).toEqual({ sharedWithCustomer: true, expiresAt: '2026-12-08T12:00:00.000Z', version: 4 });
  });

  it.each([
    ['an unknown quote', { quote: null }, 404, 'NOT_FOUND'],
    ['a quote the caller may not see', { canSee: false }, 404, 'NOT_FOUND'],
    ['an already shared quote', { quote: { sharedWithCustomer: true } }, 409, 'RFQ_ALREADY_SHARED'],
    ['a cancelled draft', { quote: { status: 'Canceled' } }, 409, 'RFQ_NOT_QUOTED'],
    ['a stale version', { expectedVersion: 2 }, 409, 'VERSION_CONFLICT'],
    ['an unpriced line', { lines: [{ agreedUnitPrice: null }] }, 409, 'QUOTE_INCOMPLETE'],
    ['a blocked customer', { account: { blockedAt: NOW } }, 409, 'RFQ_SHARE_CUSTOMER_UNAVAILABLE'],
    // `specs/199-quote-request-parties/` T024 (research R-03, FR-004b).
    ['an empty payer', { quote: { payerOrganizationId: null } }, 422, 'RFQ_PAYER_REQUIRED'],
    ['a payer no longer a candidate', { quote: { payerOrganizationId: STALE_PAYER } }, 422, 'RFQ_PAYER_NOT_CANDIDATE'],
    ['a head-office contact without roll-up', { account: { organizationId: ROOT, subtreeRollupEnabled: false } }, 409, 'RFQ_SHARE_CUSTOMER_UNAVAILABLE'],
  ] as const)('refuses %s and writes nothing', async (_name, options, statusCode, code) => {
    const { command, ctx, em, deps } = rig(options as never);
    expect(await refusal(command.run(ctx))).toMatchObject({ statusCode, code });
    expect(em.flush).not.toHaveBeenCalled();
    expect(deps.eventService.append).not.toHaveBeenCalled();
    expect(deps.notificationService.record).not.toHaveBeenCalled();
  });

  it('answers the first refusal of several, in the contract’s order', async () => {
    const shared = rig({ quote: { sharedWithCustomer: true, status: 'Canceled' }, expectedVersion: 1 });
    expect(await refusal(shared.command.run(shared.ctx))).toMatchObject({ code: 'RFQ_ALREADY_SHARED' });
    const stale = rig({ quote: { status: 'Canceled' }, expectedVersion: 1 });
    expect(await refusal(stale.command.run(stale.ctx))).toMatchObject({ code: 'RFQ_NOT_QUOTED' });
    const unpriced = rig({ expectedVersion: 1, lines: [{ agreedUnitPrice: null }] });
    expect(await refusal(unpriced.command.run(unpriced.ctx))).toMatchObject({ code: 'VERSION_CONFLICT' });
    const both = rig({ lines: [{ agreedUnitPrice: null }], account: null });
    expect(await refusal(both.command.run(both.ctx))).toMatchObject({ code: 'QUOTE_INCOMPLETE' });
    const payerFirst = rig({ quote: { payerOrganizationId: null }, account: null });
    expect(await refusal(payerFirst.command.run(payerFirst.ctx))).toMatchObject({ code: 'RFQ_PAYER_REQUIRED' });
  });

  it('a stale payer is refused with token stale, and nothing is frozen (T024)', async () => {
    const { command, ctx, quote } = rig({ quote: { payerOrganizationId: STALE_PAYER } });
    expect(await refusal(command.run(ctx))).toMatchObject({ details: { code: 'stale' } });
    expect(quote!.payerFixedAt).toBeNull();
  });

  it('shares with a head-office contact holding roll-up, judged against the branch’s root (R-05)', async () => {
    const { command, ctx, quote } = rig({ account: { organizationId: ROOT, subtreeRollupEnabled: true } });
    await command.run(ctx);
    expect(quote).toMatchObject({ sharedWithCustomer: true, payerFixedAt: NOW });
  });

  describe('closing the base quote (spec 213, research R-06)', () => {
    const derived = (base: { status: string; organizationId?: string }, extra: Record<string, unknown> = {}) =>
      rig({ quote: { baseQuoteRequestId: BASE, baseQuoteOnShare: 'close' } as never, base, ...extra });

    it('takes orders’ lock on A on this transaction, then both rows for update, then closes A as a child Command', async () => {
      const { command, ctx, em, deps, children, statements } = derived({ status: 'Created from admin' });
      const outcome = await command.run(ctx);
      expect(deps.orderQuoteSource.lockForSupersession).toHaveBeenCalledWith({ quoteRequestId: BASE, tx: em });
      const lockAt = deps.orderQuoteSource.lockForSupersession.mock.invocationCallOrder[0]!;
      const rowsAt = em.execute.mock.invocationCallOrder[statements.findIndex((sql) => /for update/.test(sql))]!;
      expect(lockAt).toBeLessThan(rowsAt);
      expect(statements.find((sql) => /for update/.test(sql))).toMatch(/order by "id" for update/);
      expect(children).toEqual([{ action: 'quote_request.supersede', objectId: BASE }]);
      // Neither Command declares revert records: nothing offers an undo (FR-057).
      expect(Object.keys(outcome)).not.toContain('revert');
    });

    it('keep open, or a base already closed, or an Order naming A: no closure', async () => {
      const kept = rig({ quote: { baseQuoteRequestId: BASE, baseQuoteOnShare: 'keep_open' } as never, base: { status: 'Pending' } });
      await kept.command.run(kept.ctx);
      expect(kept.deps.orderQuoteSource.lockForSupersession).not.toHaveBeenCalled();
      expect(kept.children).toEqual([]);
      for (const status of ['Canceled', 'Expired', 'Completed', 'Superseded']) {
        const closed = derived({ status });
        await closed.command.run(closed.ctx);
        expect(closed.children, status).toEqual([]);
      }
      const ordered = derived({ status: 'Approved' }, { orderExists: true });
      await ordered.command.run(ordered.ctx);
      expect(ordered.children).toEqual([]);
    });

    it('an accepted A needs the confirmation to have shown it accepted', async () => {
      const refused = derived({ status: 'Approved' }, { confirmedBaseQuoteStatus: 'Pending' });
      expect(await refusal(refused.command.run(refused.ctx))).toMatchObject({ statusCode: 409, code: 'RFQ_BASE_QUOTE_ACCEPTED', details: { status: 'Approved' } });
      expect(refused.em.flush).not.toHaveBeenCalled();
      const confirmed = derived({ status: 'Approved' }, { confirmedBaseQuoteStatus: 'Approved' });
      await confirmed.command.run(confirmed.ctx);
      expect(confirmed.children).toHaveLength(1);
    });

    it('A of another Organization: B is shared with its link only, a warning names both, and no status of A refuses it', async () => {
      const { command, ctx, children, deps, quote } = derived({ status: 'Approved', organizationId: OTHER_ORG });
      await command.run(ctx);
      expect(quote!.sharedWithCustomer).toBe(true);
      expect(children).toEqual([]);
      expect(deps.log.warn).toHaveBeenCalledWith(expect.objectContaining({ quoteRequestId: QUOTE, baseQuoteRequestId: BASE }), expect.any(String));
    });

    it('a choice that became close after the first read is refused VERSION_CONFLICT, and nothing is written', async () => {
      const { command, ctx, em, deps, children } = derived({ status: 'Pending' }, { choiceAtStart: 'keep_open' });
      expect(await refusal(command.run(ctx))).toMatchObject({ statusCode: 409, code: 'VERSION_CONFLICT' });
      expect(deps.orderQuoteSource.lockForSupersession).not.toHaveBeenCalled();
      expect(em.flush).not.toHaveBeenCalled();
      expect(children).toEqual([]);
    });

    it('a caller who may not see B is answered 404 before any lock: neither the orders lock nor a row lock', async () => {
      const { command, ctx, deps, statements } = derived({ status: 'Pending' }, { canSee: false });
      expect(await refusal(command.run(ctx))).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
      expect(deps.orderQuoteSource.lockForSupersession).not.toHaveBeenCalled();
      expect(statements.filter((sql) => /for update/.test(sql))).toEqual([]);
      // Control: the same share by a caller who sees B takes the orders lock on A.
      const seen = derived({ status: 'Pending' });
      await seen.command.run(seen.ctx);
      expect(seen.deps.orderQuoteSource.lockForSupersession).toHaveBeenCalledTimes(1);
    });

    it('a choice that became keep open after the first read applies: A is left open', async () => {
      const { command, ctx, children } = rig({
        quote: { baseQuoteRequestId: BASE, baseQuoteOnShare: 'keep_open' } as never,
        base: { status: 'Pending' },
        choiceAtStart: 'close',
      });
      await command.run(ctx);
      expect(children).toEqual([]);
    });
  });
});
