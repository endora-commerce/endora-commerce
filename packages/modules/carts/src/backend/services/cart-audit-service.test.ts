/**
 * `CartAuditService` records the system's own cart steps — the abandonment
 * sweep and the approval cascade — so the platform entry it lands names no
 * actor, whatever context the step ran in (issue #2502). A buyer's and an
 * operator's cart write runs as a Command (issue #2474), and the Command Bus
 * fills their actor columns; the input type admits neither.
 *
 * The ambient context is read through `getTenantContext`, replaced here so each
 * case names its own context without an AsyncLocalStorage run.
 */
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import type { AuditPort, RecordAuditInput } from '@endora-commerce/platform/kernel';
import type { TenantContext } from '@endora-commerce/platform/tenancy';

const scope = vi.hoisted(() => ({ ctx: undefined as unknown }));

vi.mock('@endora-commerce/platform/tenancy', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/platform/tenancy')>(
    '@endora-commerce/platform/tenancy',
  );
  return { ...actual, getTenantContext: () => scope.ctx };
});

const { CartAuditService } = await import('./cart-audit-service.js');
type Input = Parameters<InstanceType<typeof CartAuditService>['recordWithin']>[1][number];

const BUYER = randomUUID();
const ORG = randomUUID();

function recordingPort(): { port: AuditPort; entries: RecordAuditInput[] } {
  const entries: RecordAuditInput[] = [];
  const port = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
  } as unknown as AuditPort;
  return { port, entries };
}

/** The three actor columns the one recorded entry carries, absent read as null. */
function actorColumnsOf(ctx: Partial<TenantContext> | undefined, input: Omit<Input, 'cartId' | 'action'>) {
  scope.ctx = ctx;
  const { port, entries } = recordingPort();
  const em = {
    create: (_entity: unknown, data: Record<string, unknown>) => ({ id: randomUUID(), ...data }),
    persist: () => undefined,
  } as unknown as EntityManager;
  try {
    new CartAuditService(port).recordWithin(em, [
      { cartId: randomUUID(), action: 'line_added', ...input },
    ]);
  } finally {
    scope.ctx = undefined;
  }
  expect(entries).toHaveLength(1);
  const entry = entries[0]!;
  return {
    actorAdminUserId: entry.actorAdminUserId ?? null,
    actorCustomerAccountId: entry.actorCustomerAccountId ?? null,
    impersonatedCustomerAccountId: entry.impersonatedCustomerAccountId ?? null,
  };
}

const customerCtx: Partial<TenantContext> = {
  mode: 'single-org',
  organizationId: ORG,
  customerAccountId: BUYER,
  actor: { kind: 'customer', id: BUYER },
};

describe('CartAuditService — a system step names no actor (#2502)', () => {
  it.each(['system', 'sweep'] as const)('a %s actor records no actor at all', (actorType) => {
    const systemCtx: Partial<TenantContext> = { mode: 'system', actor: { kind: 'system' }, reason: 'test' };
    expect(actorColumnsOf(systemCtx, { actorType })).toEqual({
      actorAdminUserId: null,
      actorCustomerAccountId: null,
      impersonatedCustomerAccountId: null,
    });
    // Even inside a buyer's request: a system step the buyer's action set off is not the buyer's.
    expect(actorColumnsOf(customerCtx, { actorType })).toEqual({
      actorAdminUserId: null,
      actorCustomerAccountId: null,
      impersonatedCustomerAccountId: null,
    });
  });

  it('takes no buyer and no operator as the actor: their writes are Commands (#2474)', () => {
    // @ts-expect-error — a buyer's write runs as a Command.
    const buyer: Input = { cartId: randomUUID(), action: 'line_added', actorType: 'customer' };
    // @ts-expect-error — so does an operator's.
    const operator: Input = { cartId: randomUUID(), action: 'admin_rejected', actorType: 'platform_admin' };
    expect([buyer, operator]).toHaveLength(2);
  });
});
