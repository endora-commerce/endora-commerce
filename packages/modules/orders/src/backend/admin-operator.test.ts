import { describe, expect, it } from 'vitest';
import type { FastifyRequest } from 'fastify';
import { operatorAdminUserIdOf, resolveAdminUserId } from './admin-operator.js';

/**
 * Spec 202 (security review 3a, WARN 3/4) — the administrator an admin order route acts as. A
 * route behind `requireAdmin` always carries one; should it ever not, the line check must not read
 * the missing id as the system scope, so the route fails instead of writing unchecked lines.
 */
const ADMIN_ID = '00000000-0000-4000-8000-0000000000a9';
const req = (over: Record<string, unknown>) => over as unknown as FastifyRequest;

describe('orders — the operator of an admin route', () => {
  it('reads the production actor, then the test actor', () => {
    expect(operatorAdminUserIdOf(req({ actor: { kind: 'admin', adminUserId: ADMIN_ID } }))).toBe(ADMIN_ID);
    expect(operatorAdminUserIdOf(req({ testActor: { kind: 'admin', adminUserId: ADMIN_ID } }))).toBe(ADMIN_ID);
  });

  it('throws on a request with no administrator, never answers "no operator"', () => {
    expect(() => operatorAdminUserIdOf(req({}))).toThrow(/administrator/);
    expect(() => operatorAdminUserIdOf(req({ actor: { kind: 'admin' } }))).toThrow(/administrator/);
    expect(() => operatorAdminUserIdOf(req({ actor: { kind: 'customer', customerAccountId: 'c' } }))).toThrow(/administrator/);
  });

  it('resolveAdminUserId still answers null for a route that may be reached without one', () => {
    expect(resolveAdminUserId(req({ actor: { kind: 'api_key' } }))).toBeNull();
  });
});
