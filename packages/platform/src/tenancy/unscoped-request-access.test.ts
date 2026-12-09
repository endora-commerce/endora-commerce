import Fastify, { type FastifyInstance } from 'fastify';
import { MetadataStorage } from '@mikro-orm/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@endora-commerce/contracts';
import {
  actorTenantContext,
  refusingWiderScopeThanTheActorMayHold,
} from '../kernel/actor-tenant-context.js';
import { registerRequestScopeHook } from '../kernel/request-scope-hook.js';
import { orgScopeSql, orgScopeWhere } from './derived-scope.js';
import { withSystemScope } from './escape-hatch.js';
import { CustomerScoped, OrgScoped } from './org-scoped.decorator.js';
import { OrgWriteGuardSubscriber } from './org-write-guard.js';
import { getTenantContext } from './tenant-context.js';
import type { EventArgs } from '@mikro-orm/core';

/**
 * Tenant scoping for unauthenticated requests, stage A: observation only.
 *
 * A request that identifies nobody — no session, or an API key bound to no
 * organization — runs in the `system` scope today, so the tenant filters answer
 * "no restriction" for it. Stage A changes none of that. What it adds is one
 * structured line, written where the predicate is built, naming the route
 * pattern, the entity class and why the request had no tenant: the list of
 * places that would read nothing once such a request matches nothing.
 *
 * What is held here:
 *
 *  - **the predicates are unchanged** — `{}` from both filters and `true` from
 *    the derived SQL, exactly as before;
 *  - **the route is the pattern, never the raw URL** — a URL carries ids and
 *    tokens, a pattern carries neither;
 *  - **once per (route, entity) per process** — the line costs nothing per row
 *    and stays bounded by the route table;
 *  - **a widening the handler asked for is not reported** — `withSystemScope`
 *    opens a context of its own, and that one is the recorded hatch;
 *  - **an identified actor is never reported**, and neither is a key bound to
 *    an organization.
 */

const ORG_A = '00000000-0000-4000-8000-00000000000a';

@OrgScoped()
class UnscopedProbeOrgRow {
  organizationId!: string | null;
}

@CustomerScoped()
class UnscopedProbeCustomerRow {
  customerAccountId!: string | null;
}

type FilterCond = (
  args: Record<string, unknown>,
  type: 'read',
  em: unknown,
  options: unknown,
  entityName?: unknown,
) => Record<string, unknown>;

/** The `cond` the classification decorator attached, read back the way MikroORM reads it. */
function filterCondOf(target: { name: string }, filter: string): FilterCond {
  const path = (target as unknown as Record<symbol, string>)[MetadataStorage.PATH_SYMBOL] as string;
  const meta = MetadataStorage.getMetadata(target.name, path, target as never) as unknown as {
    filters: Record<string, { cond: FilterCond }>;
  };
  const registered = meta.filters[filter];
  if (registered === undefined) throw new Error(`no '${filter}' filter on ${target.name}`);
  return registered.cond;
}

/** The ORM's `em`, cut down to the one call the customer filter makes. */
const emWithoutOrganizationColumn = {
  getMetadata: () => ({ find: () => ({ properties: { customerAccountId: {} } }) }),
};

const EVENT = 'tenancy.unscoped_anonymous_access';

interface Line {
  readonly msg: string;
  readonly reason: string;
  readonly route: string;
  readonly entity: string | null;
  readonly site: string;
}

let written: string[] = [];

beforeEach(() => {
  written = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    written.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function lines(): Line[] {
  return written
    .flatMap((chunk) => chunk.split('\n'))
    .filter((line) => line.includes(EVENT))
    .map((line) => JSON.parse(line) as Line);
}

/**
 * The request seam as a composition has it: an auth stand-in that puts the
 * actor named by a header on the request, the platform's own mapping, and the
 * platform's own scope hook.
 */
async function appWith(register: (app: FastifyInstance) => void): Promise<FastifyInstance> {
  const app = Fastify();
  app.decorateRequest('actor', null as never);
  app.addHook('onRequest', async (request) => {
    const header = request.headers['x-actor'];
    const actors: Record<string, Actor | undefined> = {
      anonymous: { kind: 'anonymous' } as Actor,
      none: undefined,
      customer: {
        kind: 'customer',
        customerAccountId: 'customer-1',
        organizationId: ORG_A,
        impersonatorAdminUserId: null,
      } as unknown as Actor,
      'unbound-key': { kind: 'api_key', apiKeyId: 'key-1', organizationId: null } as unknown as Actor,
      'bound-key': {
        kind: 'api_key',
        apiKeyId: 'key-2',
        organizationId: ORG_A,
        customerAccountId: 'service-1',
      } as unknown as Actor,
    };
    (request as unknown as { actor: Actor | undefined }).actor = actors[String(header)];
  });
  await registerRequestScopeHook(app, {
    buildTenantContext: refusingWiderScopeThanTheActorMayHold(
      actorTenantContext({
        customerRollupScope: () => undefined,
        organizationSubtree: () => undefined,
        adminTenantScope: () => undefined,
      }),
    ),
  });
  register(app);
  await app.ready();
  return app;
}

const readBoth = () => ({
  org: filterCondOf(UnscopedProbeOrgRow, 'org')({}, 'read', undefined, undefined, 'UnscopedProbeOrgRow'),
  customer: filterCondOf(UnscopedProbeCustomerRow, 'customerAccount')(
    {},
    'read',
    emWithoutOrganizationColumn,
    undefined,
    'UnscopedProbeCustomerRow',
  ),
  mode: getTenantContext()?.mode,
});

describe('a request with no identified actor reading tenant-scoped entities', () => {
  it('answers the same predicates as before and names the route pattern and the entity once', async () => {
    const app = await appWith((a) => {
      a.get('/unscoped-probe/read/:id', async () => readBoth());
    });

    const first = await app.inject({
      method: 'GET',
      url: '/unscoped-probe/read/4f1c9a?token=abc',
      headers: { 'x-actor': 'anonymous' },
    });
    expect(first.json()).toEqual({ org: {}, customer: {}, mode: 'system' });

    expect(
      lines()
        .map(({ msg, reason, route, entity, site }) => ({ msg, reason, route, entity, site }))
        .sort((a, b) => String(a.entity).localeCompare(String(b.entity))),
    ).toEqual([
      {
        msg: EVENT,
        reason: 'unauthenticated',
        route: 'GET /unscoped-probe/read/:id',
        entity: 'UnscopedProbeCustomerRow',
        site: 'customer-filter',
      },
      {
        msg: EVENT,
        reason: 'unauthenticated',
        route: 'GET /unscoped-probe/read/:id',
        entity: 'UnscopedProbeOrgRow',
        site: 'org-filter',
      },
    ]);
    // Never the raw URL: it carries the id and the token.
    expect(written.join('')).not.toContain('4f1c9a');
    expect(written.join('')).not.toContain('token=abc');

    // The same route and entities again, with another id: nothing more.
    const second = await app.inject({
      method: 'GET',
      url: '/unscoped-probe/read/77aa01',
      headers: { 'x-actor': 'anonymous' },
    });
    expect(second.json()).toEqual({ org: {}, customer: {}, mode: 'system' });
    expect(lines()).toHaveLength(2);
    await app.close();
  });

  it('treats a request in a composition with no auth plugin as unauthenticated', async () => {
    const app = await appWith((a) => {
      a.get('/unscoped-probe/no-actor', async () => readBoth());
    });
    await app.inject({ method: 'GET', url: '/unscoped-probe/no-actor', headers: { 'x-actor': 'none' } });
    expect(new Set(lines().map((line) => `${line.reason} ${line.route}`))).toEqual(
      new Set(['unauthenticated GET /unscoped-probe/no-actor']),
    );
    await app.close();
  });

  it('names an API key bound to no organization with its own reason', async () => {
    const app = await appWith((a) => {
      a.put('/unscoped-probe/unbound-key', async () => readBoth());
    });
    const response = await app.inject({
      method: 'PUT',
      url: '/unscoped-probe/unbound-key',
      headers: { 'x-actor': 'unbound-key' },
    });
    expect(response.json()).toEqual({ org: {}, customer: {}, mode: 'system' });
    expect(new Set(lines().map((line) => `${line.reason} ${line.route}`))).toEqual(
      new Set(['unbound-api-key PUT /unscoped-probe/unbound-key']),
    );
    await app.close();
  });

  it('reports the derived-scope helpers, naming the helper', async () => {
    const app = await appWith((a) => {
      a.get('/unscoped-probe/derived', async () => ({
        sql: orgScopeSql('t.organization_id'),
        where: orgScopeWhere('order.organizationId'),
      }));
    });
    const response = await app.inject({
      method: 'GET',
      url: '/unscoped-probe/derived',
      headers: { 'x-actor': 'anonymous' },
    });
    expect(response.json()).toEqual({ sql: { sql: 'true', params: [] }, where: {} });
    expect(
      lines()
        .map((line) => `${line.route} ${line.site} ${String(line.entity)}`)
        .sort(),
    ).toEqual([
      'GET /unscoped-probe/derived orgScopeSql null',
      'GET /unscoped-probe/derived orgScopeWhere null',
    ]);
    await app.close();
  });

  it('reports an organization-scoped write, naming the entity', async () => {
    const guard = new OrgWriteGuardSubscriber();
    const app = await appWith((a) => {
      a.post('/unscoped-probe/write', async () => {
        await guard.beforeCreate({
          entity: Object.assign(new UnscopedProbeOrgRow(), { organizationId: ORG_A }),
          meta: { className: 'UnscopedProbeOrgRow' },
        } as unknown as EventArgs<object>);
        return { written: true };
      });
    });
    const response = await app.inject({
      method: 'POST',
      url: '/unscoped-probe/write',
      headers: { 'x-actor': 'anonymous' },
    });
    expect(response.json()).toEqual({ written: true });
    expect(lines().map((line) => `${line.route} ${line.site} ${String(line.entity)}`)).toEqual([
      'POST /unscoped-probe/write org-write UnscopedProbeOrgRow',
    ]);
    await app.close();
  });
});

describe('what is not reported', () => {
  it('a read inside withSystemScope: the handler asked for that widening, and the hatch records it', async () => {
    const app = await appWith((a) => {
      a.get('/unscoped-probe/hatch', async () => withSystemScope('unscoped-probe: opt in', async () => readBoth()));
    });
    const response = await app.inject({
      method: 'GET',
      url: '/unscoped-probe/hatch',
      headers: { 'x-actor': 'anonymous' },
    });
    expect(response.json()).toEqual({ org: {}, customer: {}, mode: 'system' });
    expect(lines()).toEqual([]);
    await app.close();
  });

  it('an identified customer, and an API key bound to an organization', async () => {
    const app = await appWith((a) => {
      a.get('/unscoped-probe/identified', async () => ({ mode: getTenantContext()?.mode }));
      a.get('/unscoped-probe/identified-read', async () => ({
        org: filterCondOf(UnscopedProbeOrgRow, 'org')({}, 'read', undefined, undefined, 'UnscopedProbeOrgRow'),
      }));
    });
    for (const actor of ['customer', 'bound-key']) {
      const response = await app.inject({
        method: 'GET',
        url: '/unscoped-probe/identified-read',
        headers: { 'x-actor': actor },
      });
      expect(response.json()).toEqual({ org: { organizationId: ORG_A } });
    }
    expect(lines()).toEqual([]);
    await app.close();
  });

  it('platform work with no request behind it', async () => {
    // `vitest.setup.ts` enters a plain `system` context around every test: a
    // worker's shape. It is not a request, so there is no route to name.
    expect(filterCondOf(UnscopedProbeOrgRow, 'org')({}, 'read', undefined, undefined, 'UnscopedProbeOrgRow')).toEqual(
      {},
    );
    expect(lines()).toEqual([]);
  });
});
