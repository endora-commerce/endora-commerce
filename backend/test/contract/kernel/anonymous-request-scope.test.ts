import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { getTenantContext, withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { CustomerAccount } from '../../helpers/package-entities.js';

/**
 * The harness scopes a request through the platform's own actor → context
 * mapping (`specs/203-request-scope-anonymous/`, stage A).
 *
 * It used to carry a mapping of its own, whose last line answered a `system`
 * context for anything it did not recognise. Production's mapping is the
 * platform's (`kernel/actor-tenant-context.ts`), so the day that one changes
 * what an unauthenticated request may reach, a harness copy would keep testing
 * the old answer and every contract and integration file would stay green for
 * the wrong reason. The reason string is the platform's — `actor:anonymous` —
 * which is how this file tells the two apart.
 *
 * ## The strict switch
 *
 * `TEST_ANONYMOUS_SCOPE=strict` gives an unauthenticated request the scope it
 * will have once stage C lands: one that matches no tenant-scoped row, read or
 * write. It exists only in the harness and is off by default, so every suite
 * behaves as it does today. A flow that opts in with `withSystemScope` keeps
 * working under it; a flow that relies on the unrestricted default does not,
 * which is how each stage-B change proves itself before the default moves.
 */

const PROBE = '/api/v1/_test/anonymous-request-scope';

interface ProbeAnswer {
  readonly mode: string;
  readonly reason: string | null;
  readonly actorKind: string;
  readonly allowedOrganizationIds: readonly string[] | null;
  readonly hasNotices: boolean;
  readonly customerAccounts: number;
  readonly customerAccountsThroughTheHatch: number;
}

describe('the harness maps a request to its tenant context through the platform', () => {
  let h: BackendServerHandle;
  const previous = process.env['TEST_ANONYMOUS_SCOPE'];

  beforeAll(async () => {
    h = await setupBackendServer({
      extraModules: [
        async (instance) => {
          instance.get(PROBE, async (): Promise<ProbeAnswer> => {
            const ctx = getTenantContext();
            const em = h.orm.em.fork();
            return {
              mode: ctx?.mode ?? 'none',
              reason: ctx?.reason ?? null,
              actorKind: ctx?.actor.kind ?? 'none',
              allowedOrganizationIds: ctx?.allowedOrganizationIds ? [...ctx.allowedOrganizationIds] : null,
              hasNotices: ctx?.notices !== undefined,
              customerAccounts: await em.count(CustomerAccount, {}),
              customerAccountsThroughTheHatch: await withSystemScope('anonymous-request-scope test: opt in', () =>
                h.orm.em.fork().count(CustomerAccount, {}),
              ),
            };
          });
        },
      ],
    });
  });

  afterEach(() => {
    if (previous === undefined) delete process.env['TEST_ANONYMOUS_SCOPE'];
    else process.env['TEST_ANONYMOUS_SCOPE'] = previous;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('by default, an unauthenticated request gets the platform mapping’s system scope, unchanged', async () => {
    delete process.env['TEST_ANONYMOUS_SCOPE'];
    const answer = (await h.app.inject({ method: 'GET', url: PROBE })).json() as ProbeAnswer;
    expect(answer).toMatchObject({ mode: 'system', reason: 'actor:anonymous', actorKind: 'system' });
    expect(answer.customerAccounts).toBeGreaterThan(0);
    expect(answer.customerAccounts).toBe(answer.customerAccountsThroughTheHatch);
  });

  it('under the strict switch, an unauthenticated request matches no tenant-scoped row', async () => {
    process.env['TEST_ANONYMOUS_SCOPE'] = 'strict';
    const answer = (await h.app.inject({ method: 'GET', url: PROBE })).json() as ProbeAnswer;
    expect(answer).toMatchObject({
      mode: 'allowed-set',
      allowedOrganizationIds: [],
      // No observation sink: an unauthenticated caller must not learn that
      // rows exist (Principle XI), so nothing about the refusal reaches the body.
      hasNotices: false,
      customerAccounts: 0,
    });
    // The opt-in still reaches every row: that is the one sanctioned crossing.
    expect(answer.customerAccountsThroughTheHatch).toBeGreaterThan(0);
  });

  it('under the strict switch, an identified caller is scoped exactly as before', async () => {
    process.env['TEST_ANONYMOUS_SCOPE'] = 'strict';
    const customer = (
      await h.app.inject({ method: 'GET', url: PROBE, cookies: { b2b_session: 'stub-customer-session' } })
    ).json() as ProbeAnswer;
    expect(customer).toMatchObject({ mode: 'single-org', actorKind: 'customer' });
    expect(customer.customerAccounts).toBeGreaterThan(0);

    const admin = (
      await h.app.inject({ method: 'GET', url: PROBE, cookies: { b2b_admin_session: 'stub-admin-session' } })
    ).json() as ProbeAnswer;
    expect(admin).toMatchObject({ mode: 'all', actorKind: 'admin' });
  });

  it('any other value of the switch is refused rather than read as off', async () => {
    process.env['TEST_ANONYMOUS_SCOPE'] = 'strcit';
    const response = await h.app.inject({ method: 'GET', url: PROBE });
    expect(response.statusCode).toBe(500);
  });
});
