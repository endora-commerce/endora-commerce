/**
 * Issue #2502 — the actor columns of the platform audit entry a cart action
 * lands. They come from the ambient TenantContext through `actorFromContext`,
 * exactly as the Command Bus fills them:
 *
 *  - a buyer acting for themselves → `actorCustomerAccountId`;
 *  - an operator acting as a buyer → `actorAdminUserId` (the real admin) and
 *    `impersonatedCustomerAccountId` (the buyer);
 *  - an admin → `actorAdminUserId`;
 *  - system work and the abandonment sweep → no actor at all.
 *
 * Where the context names no buyer and no impersonation — the anonymous cart
 * merged at sign-in runs before the request is the customer's — a `customer`
 * or `org_admin` actor falls back to `actorCustomerAccountId`, never to
 * `impersonatedCustomerAccountId`.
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
const ADMIN = randomUUID();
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
    new CartAuditService(() => em, port).recordWithin(em, [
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

describe('CartAuditService — actor columns from the ambient context (#2502)', () => {
  it('a buyer acting for themselves is the actorCustomerAccountId', () => {
    expect(actorColumnsOf(customerCtx, { actorType: 'customer', actorId: BUYER })).toEqual({
      actorAdminUserId: null,
      actorCustomerAccountId: BUYER,
      impersonatedCustomerAccountId: null,
    });
  });

  it('an organization administrator approving is the actorCustomerAccountId', () => {
    expect(actorColumnsOf(customerCtx, { actorType: 'org_admin', actorId: BUYER })).toEqual({
      actorAdminUserId: null,
      actorCustomerAccountId: BUYER,
      impersonatedCustomerAccountId: null,
    });
  });

  it('an operator acting as a buyer is recorded as the operator plus the buyer', () => {
    const impersonating: Partial<TenantContext> = {
      ...customerCtx,
      impersonation: { realAdminUserId: ADMIN, impersonatedCustomerAccountId: BUYER },
    };
    expect(actorColumnsOf(impersonating, { actorType: 'customer', actorId: BUYER })).toEqual({
      actorAdminUserId: ADMIN,
      actorCustomerAccountId: null,
      impersonatedCustomerAccountId: BUYER,
    });
  });

  it('a platform administrator is the actorAdminUserId', () => {
    const adminCtx: Partial<TenantContext> = { mode: 'all', actor: { kind: 'admin', id: ADMIN } };
    expect(actorColumnsOf(adminCtx, { actorType: 'platform_admin', actorId: ADMIN })).toEqual({
      actorAdminUserId: ADMIN,
      actorCustomerAccountId: null,
      impersonatedCustomerAccountId: null,
    });
  });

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

  it.each([
    ['an anonymous (system) context', { mode: 'system', actor: { kind: 'system' }, reason: 'anonymous' }],
    ['no ambient context', undefined],
  ] as const)(
    'with %s, a customer actor falls back to actorCustomerAccountId — never to impersonatedCustomerAccountId',
    (_label, ctx) => {
      for (const actorType of ['customer', 'org_admin'] as const) {
        expect(actorColumnsOf(ctx as Partial<TenantContext> | undefined, { actorType, actorId: BUYER })).toEqual({
          actorAdminUserId: null,
          actorCustomerAccountId: BUYER,
          impersonatedCustomerAccountId: null,
        });
      }
    },
  );
});
