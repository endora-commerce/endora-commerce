import type { FastifyRequest } from 'fastify';

/** Resolve the acting admin user id from the production or test actor; `null` when there is none. */
export function resolveAdminUserId(req: FastifyRequest): string | null {
  const prodActor = (req as { actor?: { kind?: string; adminUserId?: string } }).actor;
  if (prodActor?.kind === 'admin' && prodActor.adminUserId) return prodActor.adminUserId;
  const testActor = (req as { testActor?: { kind?: string; adminUserId?: string } }).testActor;
  if (testActor?.kind === 'admin' && testActor.adminUserId) return testActor.adminUserId;
  return null;
}

/**
 * Spec 202 (security review 3a, WARN 3) — the administrator an admin order route acts as, for the
 * line check of its create, preview, reorder and clone-to-quote. `requireAdmin` admits no request
 * without one; should one arrive anyway, the route fails (500) rather than letting the missing id
 * read as the system scope and the lines go unchecked.
 */
export function operatorAdminUserIdOf(req: FastifyRequest): string {
  const adminUserId = resolveAdminUserId(req);
  if (adminUserId === null) {
    throw new Error('orders: an admin order route was reached with no administrator, so its lines cannot be checked.');
  }
  return adminUserId;
}
