import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  type CustomerAccountCommandPort,
  type CustomerAccountReadPort,
  type CustomerRolePort,
  type MembershipPort,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { makeConvertToCompanyCommand } from '../../../../packages/modules/organizations/src/backend/commands/convert-to-company.command.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #2211 — `customer_accounts`' membership Commands take their locks in one
 * order (stated once, on `lockSubjectAndAdministrators` in
 * `customer-account-role-rules.ts`): the Organization rows in ascending id,
 * then the subject and — when the last-administrator guard applies — the
 * Organization's active administrators in one id-ordered statement, then a
 * reload that refuses `409 VERSION_CONFLICT` when the subject moved on.
 *
 * Before it, a move locked its subject first and the source's administrators
 * last, while a block or a role change locked only the administrators: with
 * administrators Y < X by id, "move X out" held X and waited for Y while the
 * competitor held Y and waited for X, and PostgreSQL aborted one (`40P01`).
 *
 * Each scenario is driven deterministically: a test transaction holds an
 * Organization's row — in scenario 5, an account's — `for update` (the gate),
 * and the test waits — by
 * observing `pg_stat_activity`, never by a sleep — until the Commands it
 * started are waiting on a lock or done, then releases the gate and asserts the
 * exact outcome of each.
 */
describe('the membership Commands’ lock order (issue #2211)', () => {
  let h: BackendServerHandle;
  let bus: CommandBus;
  let membership: MembershipPort;
  let accounts: CustomerAccountCommandPort;
  let members: CustomerRolePort;
  let reads: CustomerAccountReadPort;
  let events: EventBus;
  let roles: {
    changeRole(input: { organizationId: string; customerAccountId: string; roleId: string }): Command<unknown>;
  };

  const committed = () => h.em().fork();

  async function sql<T>(em: EntityManager, statement: string, params: unknown[] = []): Promise<T[]> {
    return (await em.execute(statement, params)) as T[];
  }

  const asWorker = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('test: membership lock order', fn);

  /** Two fresh ids in ascending order. */
  const ascending = (): [string, string] => [randomUUID(), randomUUID()].sort() as [string, string];

  async function company(id: string = randomUUID()): Promise<string> {
    await sql(
      committed(),
      `insert into "organizations"
         ("id","name","tax_id","status","vat_status","registered_address","path","created_at","updated_at")
       values (?, 'Lock order company', ?, 'active', 'vat_payer', '{}'::jsonb, ?, now(), now())`,
      [id, `LO${id.replace(/-/g, '').slice(0, 12).toUpperCase()}`, `/${id}/`],
    );
    return id;
  }

  /** A legacy personal Organization: personal, no recorded owner. */
  async function legacyPersonal(id: string = randomUUID()): Promise<string> {
    await sql(
      committed(),
      `insert into "organizations"
         ("id","name","tax_id","is_personal","status","vat_status","registered_address","path","created_at","updated_at")
       values (?, 'Lock order legacy personal', null, true, 'active', 'vat_exempt', '{}'::jsonb, ?, now(), now())`,
      [id, `/${id}/`],
    );
    return id;
  }

  async function account(organizationId: string, kind: 'administrator' | 'member', id: string = randomUUID()): Promise<string> {
    await sql(
      committed(),
      `insert into "customer_accounts"
         ("id","organization_id","email","password_hash","first_name","last_name","organization_role_id","created_at","updated_at")
       values (?, ?, ?, 'x', 'Ada', 'Order',
               (select "id" from "organization_roles" where "organization_id" = ? and "kind" = ?), now(), now())`,
      [id, organizationId, `${id.slice(0, 8)}-${randomUUID().slice(0, 4)}@membership-lock-order.example`, organizationId, kind],
    );
    return id;
  }

  async function roleId(organizationId: string, kind: 'administrator' | 'member'): Promise<string> {
    const [row] = await sql<{ id: string }>(
      committed(),
      `select "id" from "organization_roles" where "organization_id" = ? and "kind" = ?`,
      [organizationId, kind],
    );
    return row!.id;
  }

  /** A company with two Administrators, `lower` < `higher` by id. */
  async function companyWithTwoAdministrators(companyId?: string): Promise<{ companyId: string; lower: string; higher: string }> {
    const id = await company(companyId);
    const [lower, higher] = ascending();
    await account(id, 'administrator', lower);
    await account(id, 'administrator', higher);
    return { companyId: id, lower, higher };
  }

  /**
   * The gate: an open transaction holding a row `for update` until `release()` —
   * an Organization's, or (issue #2234) an account's.
   */
  async function gate(id: string, table: 'organizations' | 'customer_accounts' = 'organizations'): Promise<{ release: () => Promise<void> }> {
    let taken!: () => void;
    const lockTaken = new Promise<void>((resolve) => (taken = resolve));
    let free!: () => void;
    const freed = new Promise<void>((resolve) => (free = resolve));
    const holder = committed().transactional(async (tem) => {
      await sql(tem, `select 1 from "${table}" where "id" = ? for update`, [id]);
      taken();
      await freed;
    });
    holder.catch(() => undefined);
    await lockTaken;
    return {
      release: async () => {
        free();
        await holder;
      },
    };
  }

  type Tracked = { promise: Promise<unknown>; settled: () => boolean };

  function tracked(promise: Promise<unknown>): Tracked {
    let done = false;
    const p = promise.finally(() => {
      done = true;
    });
    p.catch(() => undefined);
    return { promise: p, settled: () => done };
  }

  async function lockWaiters(): Promise<number> {
    const [row] = await sql<{ n: number }>(
      committed(),
      `select count(*)::int as n from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`,
    );
    return row!.n;
  }

  /**
   * Polls `pg_stat_activity` until `n` of the Commands started are either
   * waiting on a lock or settled.
   */
  async function untilWaitingOrDone(n: number, what: string, ...started: Tracked[]): Promise<void> {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const done = started.filter((t) => t.settled()).length;
      if (done + (await lockWaiters()) >= n) return;
      if (Date.now() > deadline) throw new Error(`never reached: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  type Outcome = { ok: true } | { ok: false; statusCode: number | undefined; code: string | undefined; details: unknown };

  async function outcome(promise: Promise<unknown>): Promise<Outcome> {
    try {
      await promise;
      return { ok: true };
    } catch (error) {
      const e = error as { statusCode?: number; code?: string; details?: unknown };
      return { ok: false, statusCode: e.statusCode, code: e.code, details: e.details };
    }
  }

  async function activeAdministrators(organizationId: string): Promise<number> {
    const [row] = await sql<{ n: number }>(
      committed(),
      `select count(*)::int as n from "customer_accounts" a
         join "organization_roles" r on r."id" = a."organization_role_id"
        where a."organization_id" = ? and r."kind" = 'administrator'
          and a."deleted_at" is null and a."blocked_at" is null`,
      [organizationId],
    );
    return row!.n;
  }

  const move = (customerAccountId: string, organizationId: string): Tracked =>
    tracked(asWorker(() => membership.changeOrganization({ customerAccountId, organizationId, source: 'integration' })));

  beforeAll(async () => {
    h = await setupBackendServer();
    bus = h.container.resolve<CommandBus>('commandBus');
    membership = h.container.resolve<MembershipPort>('membershipPort');
    accounts = h.container.resolve<CustomerAccountCommandPort>('customerAccountCommandPort');
    members = h.container.resolve<CustomerRolePort>('customerRolePort');
    reads = h.container.resolve<CustomerAccountReadPort>('customerAccountReadPort');
    events = h.container.resolve<EventBus>('eventBus');
    roles = h.container.resolve<typeof roles>('customerAccountRoleCommandPort');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /**
   * 1. The two-party cycle. The move of X waits on the gated legacy target
   *    holding no account row, so the competitor on Y locks Y and X, passes and
   *    commits; released, the move counts no other active administrator.
   */
  it.each([
    ['a block', (_companyId: string, y: string, _memberRoleId: string) => accounts.block(y, {})],
    ['a soft delete', (_companyId: string, y: string, _memberRoleId: string) => accounts.softDelete(y)],
    [
      'a role change to Member',
      (companyId: string, y: string, memberRoleId: string) =>
        bus.run(roles.changeRole({ organizationId: companyId, customerAccountId: y, roleId: memberRoleId })),
    ],
    ['a removal', (companyId: string, y: string, _memberRoleId: string) => members.removeMember(companyId, y)],
  ] as const)('%s of the lower-id Administrator passes while the higher-id one is moved out; the move is refused', async (_name, competitor) => {
    const { companyId, lower: y, higher: x } = await companyWithTwoAdministrators();
    const memberRoleId = await roleId(companyId, 'member');
    const legacy = await legacyPersonal();
    const held = await gate(legacy);
    let moving: Tracked | undefined;
    let guard: Tracked | undefined;
    try {
      moving = move(x, legacy);
      await untilWaitingOrDone(1, 'the move waits on the gated target', moving);
      guard = tracked(asWorker(() => competitor(companyId, y, memberRoleId)));
      await untilWaitingOrDone(2, 'the competitor is done or waiting', moving, guard);
    } finally {
      await held.release();
    }

    const [moved, competed] = await Promise.all([outcome(moving.promise), outcome(guard.promise)]);
    expect(competed).toEqual({ ok: true });
    expect(moved).toMatchObject({ ok: false, statusCode: 409, code: ERROR_CODES.ORG_OWNER_DEPLETION });
    expect(await activeAdministrators(companyId)).toBe(1);
  });

  /**
   * 2. The three-party cycle: a move, a block and a conversion of the same
   *    company. The conversion takes the company's row `for update`, which a
   *    move holding an account row and then asking that row `for share` would
   *    queue behind — in both id orders of the gated target.
   */
  it.each([
    ['below', 0],
    ['above', 1],
  ] as const)('a move, a block and a conversion of one company settle without 40P01 (target id %s the company’s)', async (_name, legacyIndex) => {
    const ids = ascending();
    const legacy = await legacyPersonal(ids[legacyIndex]);
    const { companyId, lower: y, higher: x } = await companyWithTwoAdministrators(ids[1 - legacyIndex]);
    const held = await gate(legacy);
    let moving: Tracked | undefined;
    let blocking: Tracked | undefined;
    let converting: Tracked | undefined;
    try {
      moving = move(x, legacy);
      await untilWaitingOrDone(1, 'the move waits on the gated target', moving);
      blocking = tracked(asWorker(() => accounts.block(y, {})));
      await untilWaitingOrDone(2, 'the block is done or waiting', moving, blocking);
      converting = tracked(
        asWorker(() =>
          bus.run(
            makeConvertToCompanyCommand(
              { accounts: reads },
              {
                organizationId: companyId,
                input: {
                  name: 'Lock order company',
                  taxId: `LC${companyId.replace(/-/g, '').slice(0, 12).toUpperCase()}`,
                  registeredAddress: { street: 'ul. Firmowa 1', city: 'Gdańsk', postalCode: '80-001', country: 'PL' },
                  vatStatus: 'vat_payer',
                },
              },
            ),
          ),
        ),
      );
      await untilWaitingOrDone(3, 'the conversion is done or waiting', moving, blocking, converting);
    } finally {
      await held.release();
    }

    const [moved, blocked, converted] = await Promise.all([
      outcome(moving.promise),
      outcome(blocking.promise),
      outcome(converting.promise),
    ]);
    expect(blocked).toEqual({ ok: true });
    expect(moved).toMatchObject({ ok: false, statusCode: 409, code: ERROR_CODES.ORG_OWNER_DEPLETION });
    expect(converted).toMatchObject({
      ok: false,
      statusCode: 409,
      code: ERROR_CODES.ORGANIZATION_CONVERSION_REFUSED,
      details: { code: 'not_personal' },
    });
  });

  /**
   * 3. Two moves crossing between two legacy personal Organizations: each
   *    locks both rows, in id order, so they queue; each then finds the
   *    other's member in its target and is refused.
   */
  it('two moves crossing between two legacy personal Organizations are both refused 422 ORGANIZATION_PERSONAL', async () => {
    const [low, high] = ascending();
    await legacyPersonal(low);
    await legacyPersonal(high);
    const a = await account(low, 'administrator');
    const b = await account(high, 'administrator');
    const held = await gate(low);
    let ab: Tracked | undefined;
    let ba: Tracked | undefined;
    try {
      ab = move(a, high);
      ba = move(b, low);
      await untilWaitingOrDone(2, 'both moves wait on the gated Organization', ab, ba);
    } finally {
      await held.release();
    }

    for (const result of await Promise.all([outcome(ab.promise), outcome(ba.promise)])) {
      expect(result).toMatchObject({ ok: false, statusCode: 422, code: ERROR_CODES.ORGANIZATION_PERSONAL });
    }
  });

  /**
   * 4. Phase 3 — a move whose account another move took elsewhere while it
   *    waited is refused `409 VERSION_CONFLICT`, not written over it.
   */
  it('refuses a move 409 VERSION_CONFLICT when a concurrent move of its account committed first', async () => {
    const from = await company();
    await account(from, 'administrator');
    const x = await account(from, 'member');
    const elsewhere = await company();
    const legacy = await legacyPersonal();
    const held = await gate(legacy);
    let first: Tracked | undefined;
    try {
      first = move(x, legacy);
      await untilWaitingOrDone(1, 'the first move waits on the gated target', first);
      await asWorker(() => membership.changeOrganization({ customerAccountId: x, organizationId: elsewhere, source: 'integration' }));
    } finally {
      await held.release();
    }

    expect(await outcome(first.promise)).toMatchObject({ ok: false, statusCode: 409, code: ERROR_CODES.VERSION_CONFLICT });
    const [row] = await sql<{ organization_id: string }>(committed(), `select "organization_id" from "customer_accounts" where "id" = ?`, [x]);
    expect(row!.organization_id).toBe(elsewhere);
    const [entries] = await sql<{ n: number }>(
      committed(),
      `select count(*)::int as n from "audit_log_entries" where "action" = 'customer_account.organization.change' and "object_id" = ?`,
      [x],
    );
    expect(entries!.n).toBe(1);
  });

  /**
   * 5. Phase 3 — a block whose administrator was demoted while it waited is
   *    refused `409 VERSION_CONFLICT`. Since issue #2234 the demotion holds the
   *    Organization `for share`, as the block does, so the two meet at the
   *    administrator's account row: the gate holds it, the demotion queues on
   *    it first and the block behind it.
   */
  it('refuses a block 409 VERSION_CONFLICT when a concurrent demotion of its account committed first', async () => {
    const { companyId, lower: y } = await companyWithTwoAdministrators();
    const memberRoleId = await roleId(companyId, 'member');
    const held = await gate(y, 'customer_accounts');
    let demoting: Tracked | undefined;
    let blocking: Tracked | undefined;
    try {
      demoting = tracked(asWorker(() => bus.run(roles.changeRole({ organizationId: companyId, customerAccountId: y, roleId: memberRoleId }))));
      await untilWaitingOrDone(1, 'the demotion waits on the gated administrator', demoting);
      blocking = tracked(asWorker(() => accounts.block(y, {})));
      await untilWaitingOrDone(2, 'the block waits behind it', demoting, blocking);
    } finally {
      await held.release();
    }

    expect(await outcome(demoting.promise)).toEqual({ ok: true });
    expect(await outcome(blocking.promise)).toMatchObject({ ok: false, statusCode: 409, code: ERROR_CODES.VERSION_CONFLICT });
    // The demotion is what the block saw.
    const [demoted] = await sql<{ organization_role_id: string }>(committed(), `select "organization_role_id" from "customer_accounts" where "id" = ?`, [y]);
    expect(demoted!.organization_role_id).toBe(memberRoleId);
    const [row] = await sql<{ blocked_at: Date | null }>(committed(), `select "blocked_at" from "customer_accounts" where "id" = ?`, [y]);
    expect(row!.blocked_at).toBeNull();
  });

  /**
   * 6. Phase 3 — idempotence (issue #2234). Two identical role writes to one
   *    account, the second queued behind the first on the gated account row:
   *    the second reloads a row that already holds its own target and answers
   *    as its no-op — no `409`, no second audit entry, no second event.
   */
  it.each([
    [
      'promote_organization_admin',
      'customer_account.promote_organization_admin',
      (_companyId: string, x: string, _administratorRoleId: string) => accounts.promoteToOrganizationAdmin(x),
    ],
    [
      'change_role to Administrator',
      'customer_account.change_role',
      (companyId: string, x: string, administratorRoleId: string) =>
        bus.run(roles.changeRole({ organizationId: companyId, customerAccountId: x, roleId: administratorRoleId })),
    ],
  ] as const)('two concurrent %s calls on one account: one changes it, the other is a no-op', async (_name, action, write) => {
    const companyId = await company();
    await account(companyId, 'administrator');
    const x = await account(companyId, 'member');
    const administratorRoleId = await roleId(companyId, 'administrator');
    const seen: unknown[] = [];
    const off = events.on('customer_account.organization_role_changed.v1', (event) => {
      if ((event as { customerAccountId?: string }).customerAccountId === x) seen.push(event);
    });
    const held = await gate(x, 'customer_accounts');
    let first: Tracked | undefined;
    let second: Tracked | undefined;
    try {
      first = tracked(asWorker(() => write(companyId, x, administratorRoleId)));
      await untilWaitingOrDone(1, 'the first write waits on the gated account', first);
      second = tracked(asWorker(() => write(companyId, x, administratorRoleId)));
      await untilWaitingOrDone(2, 'the second write waits behind it', first, second);
    } finally {
      await held.release();
    }

    try {
      expect(await Promise.all([outcome(first.promise), outcome(second.promise)])).toEqual([{ ok: true }, { ok: true }]);
      const [row] = await sql<{ organization_role_id: string }>(committed(), `select "organization_role_id" from "customer_accounts" where "id" = ?`, [x]);
      expect(row!.organization_role_id).toBe(administratorRoleId);
      const [entries] = await sql<{ n: number }>(
        committed(),
        `select count(*)::int as n from "audit_log_entries" where "action" = ? and "object_id" = ?`,
        [action, companyId],
      );
      expect(entries!.n).toBe(1);
      expect(seen).toHaveLength(1);
    } finally {
      off();
    }
  });

  /**
   * 7. Phase 3 — a detach is excluded from the same-target no-op (issue #2234
   *    review): its target, the account's own personal Organization, does not
   *    exist until Phase 4 provisions it, so Phase 3 has no target to compare.
   *    Two concurrent detaches of one account: the second, queued behind the
   *    first on the gated account row, reloads an account that has changed
   *    Organization and is refused `409 VERSION_CONFLICT`; exactly one personal
   *    Organization is provisioned.
   */
  it('two concurrent detaches of one account: one detaches it, the other is refused 409 VERSION_CONFLICT', async () => {
    const companyId = await company();
    await account(companyId, 'administrator');
    const x = await account(companyId, 'member');
    const held = await gate(x, 'customer_accounts');
    let first: Tracked | undefined;
    let second: Tracked | undefined;
    try {
      first = tracked(asWorker(() => membership.detachToPersonal({ customerAccountId: x, source: 'integration' })));
      await untilWaitingOrDone(1, 'the first detach waits on the gated account', first);
      second = tracked(asWorker(() => membership.detachToPersonal({ customerAccountId: x, source: 'integration' })));
      await untilWaitingOrDone(2, 'the second detach waits behind it', first, second);
    } finally {
      await held.release();
    }

    expect(await Promise.all([outcome(first.promise), outcome(second.promise)])).toEqual([
      { ok: true },
      { ok: false, statusCode: 409, code: ERROR_CODES.VERSION_CONFLICT, details: undefined },
    ]);
    const personal = await sql<{ id: string }>(committed(), `select "id" from "organizations" where "personal_account_id" = ?`, [x]);
    expect(personal).toHaveLength(1);
    const [row] = await sql<{ organization_id: string }>(committed(), `select "organization_id" from "customer_accounts" where "id" = ?`, [x]);
    expect(row!.organization_id).toBe(personal[0]!.id);
    const [entries] = await sql<{ n: number }>(
      committed(),
      `select count(*)::int as n from "audit_log_entries" where "action" = 'customer_account.organization.change' and "object_id" = ?`,
      [x],
    );
    expect(entries!.n).toBe(1);
  });
});
