import type { TenantContext } from '@endora-commerce/platform/tenancy';

import type { TestActor } from './test-actors.js';

/**
 * The harness's strict switch for unauthenticated requests
 * (`specs/203-request-scope-anonymous/`, stage A). Test-only; there is no
 * production equivalent and there will be none (Principle IV: no runtime
 * toggle).
 *
 * `TEST_ANONYMOUS_SCOPE=strict` answers a request that identifies nobody with
 * the scope stage C will give it: one that matches **no** tenant-scoped row.
 * Read and write alike — the org filter, the customer filter, the derived-scope
 * helpers and the org write guard all read an empty allowed set as "nothing".
 * Unset (or `off`) the switch does nothing and the request gets the platform's
 * mapping, so every suite behaves exactly as it does without it.
 *
 * What it is for: a stage-B change opts a guest flow in through
 * `withSystemScope`, and proves it by running that flow's tests with the switch
 * on. A flow still relying on the unrestricted default fails under it, which is
 * the work list the switch exists to produce.
 *
 * How the context is spelled, and why:
 *
 *  - `allowed-set` with an **empty** list, never a null organization: a null
 *    predicate would match exactly the guest-owned rows (a guest cart, a guest
 *    return case), which is the opposite of nothing.
 *  - **no `notices` sink**: an unauthenticated caller must not learn that rows
 *    exist, so the refusal puts nothing on the response envelope.
 *  - actor `system`, as today's context has: stage A changes no actor kind, so
 *    the Command records and the actor checks see what they see without it.
 *    The switch is about the tenant predicates only.
 *
 * Read on every request, so one file may flip it between cases. Any other value
 * is refused rather than read as "off": a misspelt switch that silently tested
 * the default would report a flow as ready when it was never measured.
 */
export function strictAnonymousScope(actor: TestActor | undefined): TenantContext | undefined {
  const value = process.env['TEST_ANONYMOUS_SCOPE'];
  if (value === undefined || value === '' || value === 'off') return undefined;
  if (value !== 'strict') {
    throw new Error(`TEST_ANONYMOUS_SCOPE must be \`strict\`, \`off\` or unset; it is \`${value}\`.`);
  }
  if (actor !== undefined && actor !== null && actor.kind !== 'anonymous') return undefined;
  return {
    mode: 'allowed-set',
    allowedOrganizationIds: [],
    actor: { kind: 'system' },
    reason: 'test-anonymous-scope:strict',
  };
}
