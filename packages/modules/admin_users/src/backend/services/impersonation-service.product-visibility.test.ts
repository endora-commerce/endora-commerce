import type { EntityManager } from '@mikro-orm/postgresql';
import type { AuthSessionPort, CustomerAccountReadPort } from '@endora-commerce/contracts';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { describe, expect, it, vi } from 'vitest';
import { ImpersonationService } from './impersonation-service.js';

/**
 * `specs/202-product-visibility-rules/` (T124; FR-099, FR-100, P2; TM-18) — an administrator whose role is mapped to a
 * product visibility category, or fail-closed, cannot start an impersonation: on the buyer routes
 * the session acts as the customer, with no administrator line check.
 *
 * `start` refuses after the caller's own checks (the administrator row) and before the target is
 * looked up, so the answer is the same whether the customer exists; nothing is audited, no reason
 * row is written and no session is minted. `assertMayStart` is the same check on its own, for a
 * route that must refuse before its own target lookup.
 */

const ADMIN_ID = '00000000-0000-4000-8000-000000193b01';
const CUSTOMER_ID = '00000000-0000-4000-8000-000000193b02';
const ORG_ID = '00000000-0000-4000-8000-000000193b03';

const REFUSAL = {
  statusCode: 403,
  code: 'FORBIDDEN',
  details: { reason: 'product_visibility_restricted', code: 'product_visibility_restricted_impersonation_start' },
};

function build(restricted: boolean | Error) {
  const findOne = vi.fn(async () => ({ id: ADMIN_ID }));
  const create = vi.fn(() => ({ id: 'reason-1' }));
  const em = {
    findOne,
    transactional: async <T>(fn: (tx: unknown) => Promise<T>) => fn({ create }),
  } as unknown as EntityManager;
  const findById = vi.fn(async () => ({ id: CUSTOMER_ID, organizationId: ORG_ID, deletedAt: null }));
  const findInOrganization = vi.fn(async () => ({ id: CUSTOMER_ID, organizationId: ORG_ID, deletedAt: null }));
  const customerAccounts = { findById, findInOrganization } as unknown as CustomerAccountReadPort;
  const createSession = vi.fn(async () => ({
    session: { id: 'imp-1' },
    cookieValue: 'imp-1.raw',
    expiresAt: new Date('2026-12-31T00:00:00.000Z'),
  }));
  const recordWithin = vi.fn();
  const order: string[] = [];
  findOne.mockImplementation(async () => {
    order.push('admin row');
    return { id: ADMIN_ID };
  });
  const isRestricted = vi.fn(async (adminUserId: string) => {
    order.push('restriction');
    expect(adminUserId).toBe(ADMIN_ID);
    if (restricted instanceof Error) throw restricted;
    return restricted;
  });
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const service = new ImpersonationService(
    () => em,
    { createSession } as unknown as AuthSessionPort,
    customerAccounts,
    { recordWithin } as unknown as AuditPort,
    { isRestricted },
    log,
  );
  const start = (organizationId: string | null) =>
    service.start({
      adminUserId: ADMIN_ID,
      adminSessionCookieValue: 'admin.raw',
      customerAccountId: CUSTOMER_ID,
      organizationId,
      reason: 'a support call',
    });
  return { service, start, findById, findInOrganization, createSession, recordWithin, create, isRestricted, log, order };
}

describe('ImpersonationService — a restricted administrator cannot start (spec 202, FR-099)', () => {
  it.each([
    ['the organisations route', ORG_ID],
    ['the customers route', null],
  ])('start refuses on %s after the administrator row and before the target lookup', async (_route, organizationId) => {
    const { start, findById, findInOrganization, createSession, recordWithin, create, log, order } = build(true);

    const refusal = await start(organizationId).then(
      () => {
        throw new Error('expected a refusal');
      },
      (error: unknown) => error as { details: unknown },
    );

    expect(refusal).toMatchObject(REFUSAL);
    expect(refusal.details).toEqual(REFUSAL.details);
    expect(order).toEqual(['admin row', 'restriction']);
    expect(findById).not.toHaveBeenCalled();
    expect(findInOrganization).not.toHaveBeenCalled();
    expect(recordWithin).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]![0]).toMatchObject({ adminUserId: ADMIN_ID, action: 'impersonation.start', reason: 'product_visibility_restricted' });
    expect(JSON.stringify(log.warn.mock.calls[0]![0])).not.toContain(CUSTOMER_ID);
  });

  it('assertMayStart gives the same refusal and reads nothing of the target', async () => {
    const { service, findById, findInOrganization, createSession } = build(true);
    await expect(service.assertMayStart(ADMIN_ID)).rejects.toMatchObject(REFUSAL);
    expect(findById).not.toHaveBeenCalled();
    expect(findInOrganization).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });

  it('assertMayStart resolves for an unrestricted administrator, and while the module is absent', async () => {
    // The reader answers `false` both for an unrestricted administrator and for the module absent
    // or off (the degrading shell decides that before the port): one case for the service.
    const { service, log } = build(false);
    await expect(service.assertMayStart(ADMIN_ID)).resolves.toBeUndefined();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('an unrestricted administrator starts as today', async () => {
    const { start, findInOrganization, createSession, recordWithin } = build(false);
    const started = await start(ORG_ID);
    expect(started.impersonationSessionId).toBe('imp-1');
    expect(findInOrganization).toHaveBeenCalledTimes(1);
    expect(recordWithin).toHaveBeenCalledTimes(1);
    expect(createSession).toHaveBeenCalledTimes(1);
  });

  it('does not catch a failing restriction read: no session is minted (TM-3 (4))', async () => {
    const failure = new Error('scope unreadable');
    const { start, service, createSession } = build(failure);
    await expect(start(ORG_ID)).rejects.toBe(failure);
    await expect(service.assertMayStart(ADMIN_ID)).rejects.toBe(failure);
    expect(createSession).not.toHaveBeenCalled();
  });
});
