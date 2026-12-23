import { describe, expect, it, vi } from 'vitest';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { QuoteRequest } from '../entities/quote-request.entity.js';

/**
 * Issue #2390 — an operator's write answers an error only when nothing was
 * committed. The answer (`serializeFull`, and on the create its availability
 * warnings) is built inside the write's Command, on its transactional
 * EntityManager, before the commit: a failure to build it rolls the write back,
 * so a client that retries a failed create cannot make a second quote request,
 * and once the Command has committed the write answers success.
 *
 * The Commands themselves are stand-ins here — each records the audit state,
 * event and hook data the real one would — and the bus is a fake that commits
 * only when the Command's `run` returned. What is measured is the service: that
 * it builds the answer inside the Command, and that the Command the bus records
 * is the write's own, its audit state, event and hook data unchanged. Measured
 * against the database in
 * `backend/test/integration/quote_requests/answer-before-commit.test.ts`.
 */

const QUOTE_ID = '00000000-0000-4000-8000-0000000002a1';
const ORG_ID = '00000000-0000-4000-8000-0000000002b1';
const PRODUCT_ID = '00000000-0000-4000-8000-0000000002c1';
const ADMIN = { adminUserId: '00000000-0000-4000-8000-0000000002d1', isPlatformAdmin: true, roleLabel: 'Platform administrator' };

const quote = Object.assign(new QuoteRequest(), { id: QUOTE_ID, organizationId: ORG_ID, version: 3 });

/** The write's own audit state, event and hook data, as a stand-in Command records them. */
const before = { status: 'Pending' };
const after = { status: 'Approved' };

function standIn<T>(action: string, result: T, extra: Partial<Command<T>> = {}): Command<T> {
  return {
    action,
    objectType: 'quote_request',
    objectId: QUOTE_ID,
    event: () => ({ eventName: `${action}.v1`, payload: { rfqId: QUOTE_ID } as never }),
    run: async () => ({ result, before, after }),
    ...extra,
  };
}

vi.mock('../commands/quote-request-admin-commands.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../commands/quote-request-admin-commands.js')>()),
  makeApproveQuoteRequestCommand: () => standIn('quote_request.approve', quote),
  makeCancelQuoteRequestCommand: () => standIn('quote_request.cancel', quote),
  makeAssignQuoteRequestCommand: () => standIn('quote_request.assign', quote),
  makeModifyQuoteRequestCommand: () => standIn('quote_request.modify', quote),
  makeCreateOnBehalfCommand: () => standIn('quote_request.create_on_behalf', quote),
}));
vi.mock('../commands/party-commands.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../commands/party-commands.js')>()),
  makeChangeQuoteRequestPartiesCommand: () => standIn('quote_request.change_parties', quote),
}));
vi.mock('../commands/share-command.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../commands/share-command.js')>()),
  makeShareQuoteRequestCommand: () =>
    standIn('quote_request.share', { quote }, { hookData: ({ quote: shared }) => ({ quoteRequestId: shared.id }) }),
}));

const { RfqAdminService } = await import('./rfq-admin-service.js');

/** What the fake bus committed: the Command's own audit state, event and hook data. */
interface Committed {
  action: string;
  before: unknown;
  after: unknown;
  event: unknown;
  hookData: unknown;
}

/** The transactional EntityManager the fake bus hands the Command. */
const TX_EM = { transactional: true } as never;

function service(options: { serializeFull?: () => Promise<unknown>; warnings?: () => Promise<Set<string>> } = {}) {
  const committed: Committed[] = [];
  const order: string[] = [];
  const bus = {
    run: async <T>(command: Command<T>): Promise<T> => {
      const ctx = { em: TX_EM, actor: { actorAdminUserId: ADMIN.adminUserId, impersonatedCustomerAccountId: null, kind: 'admin' } } as CommandContext;
      // Anything `run` throws rolls the transaction back: nothing is committed.
      const outcome = await command.run(ctx);
      committed.push({
        action: command.action,
        before: outcome.before,
        after: outcome.after,
        event: command.event?.(outcome.result),
        hookData: command.hookData?.(outcome.result),
      });
      order.push('commit');
      return outcome.result;
    },
  };
  const answer = { id: QUOTE_ID, version: 3, items: [] };
  const serializeFull = vi.fn(
    options.serializeFull ??
      (async () => {
        order.push('serialize');
        return answer;
      }),
  );
  const filterAvailable = vi.fn(options.warnings ?? (async () => new Set<string>()));
  const svc = new RfqAdminService({
    emFactory: () => ({ outsideTheWrite: true }),
    commandBus: bus,
    notificationKick: () => order.push('kick'),
    rfqService: { serializeFull },
    quoteVisibility: { current: async () => null, sees: async () => true },
    salesRepAssignment: { canSeeOrganization: async () => true },
    catalogAvailability: { filterAvailable },
    // Spec 202 — the no-fixed-price marker, added after the commit; nothing is marked here.
    productVisibility: { noFixedPriceLines: async () => [] },
  } as never);
  return { svc, committed, order, serializeFull, filterAvailable, answer };
}

const createBody = {
  organizationId: ORG_ID,
  customerAccountId: '00000000-0000-4000-8000-0000000002e1',
  salesChannelId: '00000000-0000-4000-8000-0000000002f1',
  items: [{ productId: PRODUCT_ID, quantity: 1 }],
} as never;

const writes = [
  ['createOnBehalf', 'quote_request.create_on_behalf', (s: InstanceType<typeof RfqAdminService>) => s.createOnBehalf(ADMIN, createBody)],
  ['modify', 'quote_request.modify', (s: InstanceType<typeof RfqAdminService>) => s.modify(ADMIN, QUOTE_ID, 2, {} as never)],
  ['share', 'quote_request.share', (s: InstanceType<typeof RfqAdminService>) => s.share(ADMIN, QUOTE_ID, 2)],
  ['approve', 'quote_request.approve', (s: InstanceType<typeof RfqAdminService>) => s.approve(ADMIN, QUOTE_ID, 2, undefined)],
  ['cancel', 'quote_request.cancel', (s: InstanceType<typeof RfqAdminService>) => s.cancel(ADMIN, QUOTE_ID, 2, undefined)],
  ['assign', 'quote_request.assign', (s: InstanceType<typeof RfqAdminService>) => s.assign(ADMIN, QUOTE_ID, ADMIN.adminUserId)],
  [
    'changeParties',
    'quote_request.change_parties',
    (s: InstanceType<typeof RfqAdminService>) => s.changeParties(ADMIN, QUOTE_ID, 2, {} as never),
  ],
] as const;

describe('RfqAdminService — an operator write answers an error only when nothing was committed (#2390)', () => {
  it.each(writes)('%s: an answer that cannot be built rolls the write back', async (_name, _action, write) => {
    const boom = new Error('serializeFull failed');
    const { svc, committed, order } = service({ serializeFull: async () => Promise.reject(boom) });
    await expect(write(svc)).rejects.toBe(boom);
    expect(committed).toEqual([]);
    // Nothing committed, so no delivery is woken either.
    expect(order).not.toContain('kick');
  });

  it.each(writes)('%s: the answer is built inside the Command, on its transactional em', async (_name, action, write) => {
    const { svc, committed, order, serializeFull, answer } = service();
    const result = await write(svc);
    const dto = 'quote' in result && 'warnings' in result ? result.quote : result;
    expect(dto).toBe(answer);
    expect(serializeFull).toHaveBeenCalledTimes(1);
    // `specs/219-quote-base-document/` T011 — told its reader: the requesting administrator, never a boolean.
    expect(serializeFull).toHaveBeenCalledWith(TX_EM, quote, expect.objectContaining({ audience: 'admin', visibleAmong: expect.any(Function) }));
    expect(order.indexOf('serialize')).toBeLessThan(order.indexOf('commit'));
    // The Command the bus ran is the write's own: its action, audit state and event unchanged.
    expect(committed).toEqual([
      expect.objectContaining({ action, before, after, event: { eventName: `${action}.v1`, payload: { rfqId: QUOTE_ID } } }),
    ]);
  });

  it('share: the hook data is the share’s own', async () => {
    const { svc, committed } = service();
    await svc.share(ADMIN, QUOTE_ID, 2);
    expect(committed[0]!.hookData).toEqual({ quoteRequestId: QUOTE_ID });
  });

  it('createOnBehalf: the availability warnings are part of the answer, read before the commit', async () => {
    const { svc, committed, order } = service({
      warnings: async () => {
        order.push('warnings');
        return new Set<string>();
      },
    });
    const answered = await svc.createOnBehalf(ADMIN, createBody);
    expect(answered.warnings).toEqual([{ productId: PRODUCT_ID, code: 'PRODUCT_UNAVAILABLE_IN_SCOPE' }]);
    expect(order.indexOf('warnings')).toBeLessThan(order.indexOf('commit'));
    expect(committed).toHaveLength(1);
  });

  it('createOnBehalf: warnings that cannot be read roll the create back', async () => {
    const boom = new Error('catalog unavailable');
    const { svc, committed } = service({ warnings: async () => Promise.reject(boom) });
    await expect(svc.createOnBehalf(ADMIN, createBody)).rejects.toBe(boom);
    expect(committed).toEqual([]);
  });
});
