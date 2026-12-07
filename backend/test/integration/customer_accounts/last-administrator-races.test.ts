import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, type CustomerAccountCommandPort } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #1965 — the three races the last-administrator guard was left open to
 * after #1956, each driven against Postgres with the two writes genuinely in
 * flight at once:
 *
 *  1. a promotion racing a block of the same member, whose role the block read
 *     before the lock (the issue's T1/T2/T3 scenario);
 *  2. a double block — of a company's two administrators at once, and of one
 *     account twice;
 *  3. an operator's unassign (`DELETE /api/v1/admin/customers/:id/organization`,
 *     `membershipPort.detachToPersonal`) racing a block.
 *
 * Overlap is forced, never hoped for: a test transaction holds a row
 * `for update` (the gate) — the subject's account row, or the company's
 * Organization row, which a block of an administrator and a detach both take
 * `for share` in Phase 1 of the lock order stated on
 * `lockSubjectAndAdministrators` (`customer-account-role-rules.ts`). Every
 * racing write is started and observed waiting on a lock in
 * `pg_stat_activity` — so each has already taken its unlocked Phase 0 read —
 * before the gate is released. In every case the company ends with an active
 * administrator, and only one write of each race takes effect.
 */
describe('the last-administrator guard under concurrent writes (issue #1965)', () => {
  let h: BackendServerHandle;
  let bus: CommandBus;
  let accounts: CustomerAccountCommandPort;
  let roles: {
    changeRole(input: { organizationId: string; customerAccountId: string; roleId: string }): Command<unknown>;
  };
  const admin = { b2b_session: 'stub-admin-session' };

  const committed = () => h.em().fork();

  async function sql<T>(em: EntityManager, statement: string, params: unknown[] = []): Promise<T[]> {
    return (await em.execute(statement, params)) as T[];
  }

  const asWorker = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('test: last-administrator races', fn);

  async function company(): Promise<string> {
    const id = randomUUID();
    await sql(
      committed(),
      `insert into "organizations"
         ("id","name","tax_id","status","vat_status","registered_address","path","created_at","updated_at")
       values (?, 'Last admin race company', ?, 'active', 'vat_payer', '{}'::jsonb, ?, now(), now())`,
      [id, `LR${id.replace(/-/g, '').slice(0, 12).toUpperCase()}`, `/${id}/`],
    );
    return id;
  }

  async function account(organizationId: string, kind: 'administrator' | 'member'): Promise<string> {
    const id = randomUUID();
    await sql(
      committed(),
      `insert into "customer_accounts"
         ("id","organization_id","email","password_hash","first_name","last_name","organization_role_id","created_at","updated_at")
       values (?, ?, ?, 'x', 'Ada', 'Race',
               (select "id" from "organization_roles" where "organization_id" = ? and "kind" = ?), now(), now())`,
      [id, organizationId, `${id.slice(0, 8)}-${randomUUID().slice(0, 4)}@last-admin-races.example`, organizationId, kind],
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

  async function companyWithTwoAdministrators(): Promise<{ companyId: string; a: string; b: string }> {
    const companyId = await company();
    return { companyId, a: await account(companyId, 'administrator'), b: await account(companyId, 'administrator') };
  }

  /** The gate: an open transaction holding a row `for update` until `release()`. */
  async function gate(id: string, table: 'organizations' | 'customer_accounts'): Promise<{ release: () => Promise<void> }> {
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

  /** Polls `pg_stat_activity` until `n` of the writes started are waiting on a lock or settled. */
  async function untilWaitingOrDone(n: number, what: string, ...started: Tracked[]): Promise<void> {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const done = started.filter((t) => t.settled()).length;
      if (done + (await lockWaiters()) >= n) return;
      if (Date.now() > deadline) throw new Error(`never reached: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  /** Every write is started, then seen waiting, before the gate opens; answers each one's outcome. */
  async function race(held: { release: () => Promise<void> }, writes: Array<() => Promise<unknown>>): Promise<Outcome[]> {
    const started: Tracked[] = [];
    try {
      for (const write of writes) {
        started.push(tracked(write()));
        await untilWaitingOrDone(started.length, `write ${started.length} waits on the gate`, ...started);
      }
      // Overlap is the point: none may have finished on its own while the gate was shut.
      expect(started.filter((t) => t.settled())).toHaveLength(0);
    } finally {
      await held.release();
    }
    return Promise.all(started.map((t) => outcome(t.promise)));
  }

  type Outcome = { ok: true } | { ok: false; statusCode: number | undefined; code: string | undefined };

  async function outcome(promise: Promise<unknown>): Promise<Outcome> {
    try {
      await promise;
      return { ok: true };
    } catch (error) {
      const e = error as { statusCode?: number; code?: string };
      return { ok: false, statusCode: e.statusCode, code: e.code };
    }
  }

  /** The admin unassign route, answering its outcome the way a Command's rejection reads. */
  async function unassign(customerAccountId: string): Promise<unknown> {
    const res = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/customers/${customerAccountId}/organization`,
      cookies: admin,
    });
    if (res.statusCode === 200) return res.json();
    const body = res.json() as { error?: { code?: string } };
    throw Object.assign(new Error(res.body), { statusCode: res.statusCode, code: body.error?.code });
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

  async function auditEntries(action: string, objectId: string): Promise<number> {
    const [row] = await sql<{ n: number }>(
      committed(),
      `select count(*)::int as n from "audit_log_entries" where "action" = ? and "object_id" = ?`,
      [action, objectId],
    );
    return row!.n;
  }

  async function accountRow(id: string): Promise<{ organization_id: string; organization_role_id: string; blocked_at: Date | null }> {
    const [row] = await sql<{ organization_id: string; organization_role_id: string; blocked_at: Date | null }>(
      committed(),
      `select "organization_id", "organization_role_id", "blocked_at" from "customer_accounts" where "id" = ?`,
      [id],
    );
    return row!;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    bus = h.container.resolve<CommandBus>('commandBus');
    accounts = h.container.resolve<CustomerAccountCommandPort>('customerAccountCommandPort');
    roles = h.container.resolve<typeof roles>('customerAccountRoleCommandPort');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /**
   * 1. The issue's first scenario. A is the company's administrator, B a
   *    member. The block of B reads B as a member — so, unlocked, it would skip
   *    the guard — while a promotion of B is queued ahead of it on B's row. The
   *    promotion commits; the block reloads B under its lock, finds the role it
   *    read replaced and is refused `409 VERSION_CONFLICT` rather than blocking
   *    an administrator it never guarded. The demotion of A that the issue then
   *    runs passes, because B is an unblocked administrator.
   */
  it('a block of a member that a concurrent promotion made an administrator is refused; the company keeps an administrator', async () => {
    const companyId = await company();
    const a = await account(companyId, 'administrator');
    const b = await account(companyId, 'member');
    const administratorRoleId = await roleId(companyId, 'administrator');
    const memberRoleId = await roleId(companyId, 'member');

    const [promoted, blocked] = await race(await gate(b, 'customer_accounts'), [
      () => asWorker(() => accounts.promoteToOrganizationAdmin(b)),
      () => asWorker(() => accounts.block(b, {})),
    ]);

    expect(promoted).toEqual({ ok: true });
    expect(blocked).toEqual({ ok: false, statusCode: 409, code: ERROR_CODES.VERSION_CONFLICT });
    expect(await accountRow(b)).toMatchObject({ organization_role_id: administratorRoleId, blocked_at: null });
    expect(await auditEntries('customer_account.blocked', b)).toBe(0);

    await asWorker(() => bus.run(roles.changeRole({ organizationId: companyId, customerAccountId: a, roleId: memberRoleId })));
    expect(await activeAdministrators(companyId)).toBe(1);
  });

  /**
   * 1b. The same race the other way round: the block is queued first, blocks
   *    the member B, and the promotion behind it then makes B a *blocked*
   *    administrator. Neither write is a depletion, so both pass — and the
   *    issue's demotion of A is the one refused, by the guard, because a
   *    blocked administrator is not counted.
   */
  it('a promotion queued behind a block of the same member leaves a blocked administrator the guard does not count', async () => {
    const companyId = await company();
    const a = await account(companyId, 'administrator');
    const b = await account(companyId, 'member');
    const memberRoleId = await roleId(companyId, 'member');

    const [blocked, promoted] = await race(await gate(b, 'customer_accounts'), [
      () => asWorker(() => accounts.block(b, {})),
      () => asWorker(() => accounts.promoteToOrganizationAdmin(b)),
    ]);

    expect(blocked).toEqual({ ok: true });
    expect(promoted).toEqual({ ok: true });
    expect((await accountRow(b)).blocked_at).not.toBeNull();

    const demoted = await outcome(
      asWorker(() => bus.run(roles.changeRole({ organizationId: companyId, customerAccountId: a, roleId: memberRoleId }))),
    );
    expect(demoted).toEqual({ ok: false, statusCode: 409, code: ERROR_CODES.CANNOT_DEMOTE_LAST_ADMIN });
    expect(await activeAdministrators(companyId)).toBe(1);
  });

  /**
   * 2a. Both of a company's administrators blocked at once. Both blocks read
   *    their subject, queue on the gated company row they take `for share`, and
   *    are released together into Phase 2: exactly one blocks, the other counts
   *    no remaining administrator and is refused `409 ORG_OWNER_DEPLETION`.
   */
  it('of two concurrent blocks of a company’s two administrators exactly one passes', async () => {
    const { companyId, a, b } = await companyWithTwoAdministrators();

    const outcomes = await race(await gate(companyId, 'organizations'), [
      () => asWorker(() => accounts.block(a, {})),
      () => asWorker(() => accounts.block(b, {})),
    ]);

    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(outcomes.filter((o) => !o.ok)).toEqual([{ ok: false, statusCode: 409, code: ERROR_CODES.ORG_OWNER_DEPLETION }]);
    expect(await activeAdministrators(companyId)).toBe(1);
    expect((await auditEntries('customer_account.blocked', a)) + (await auditEntries('customer_account.blocked', b))).toBe(1);
  });

  /**
   * 2b. The issue's third path: one account blocked twice at once. Both blocks
   *    pass the unlocked "already blocked" check and queue on the account's
   *    row; the second reloads a blocked account and answers as the idempotent
   *    no-op — one block, one `customer_account.blocked` entry.
   */
  it('two concurrent blocks of one account block it once and record one audit entry', async () => {
    const { companyId, b } = await companyWithTwoAdministrators();

    const outcomes = await race(await gate(b, 'customer_accounts'), [
      () => asWorker(() => accounts.block(b, {})),
      () => asWorker(() => accounts.block(b, {})),
    ]);

    expect(outcomes).toEqual([{ ok: true }, { ok: true }]);
    expect((await accountRow(b)).blocked_at).not.toBeNull();
    expect(await auditEntries('customer_account.blocked', b)).toBe(1);
    expect(await activeAdministrators(companyId)).toBe(1);
  });

  /**
   * 3. The issue's second path: an operator unassigns administrator B while
   *    administrator A is blocked. The unassign is
   *    `membershipPort.detachToPersonal`, which takes the company row
   *    `for share` and the holders' lock like the block. Both queue on the gated
   *    company row and are released together: exactly one passes, the other is
   *    refused `409 ORG_OWNER_DEPLETION`, whichever order they lock in.
   */
  it.each([
    ['the unassign started first', true],
    ['the block started first', false],
  ] as const)('of an unassign and a block of a company’s two administrators exactly one passes (%s)', async (_name, unassignFirst) => {
    const { companyId, a, b } = await companyWithTwoAdministrators();
    const unassigning = () => unassign(b);
    const blocking = () => asWorker(() => accounts.block(a, {}));

    const outcomes = await race(
      await gate(companyId, 'organizations'),
      unassignFirst ? [unassigning, blocking] : [blocking, unassigning],
    );

    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(outcomes.filter((o) => !o.ok)).toEqual([{ ok: false, statusCode: 409, code: ERROR_CODES.ORG_OWNER_DEPLETION }]);
    expect(await activeAdministrators(companyId)).toBe(1);
    const [unassigned] = unassignFirst ? outcomes : [outcomes[1]!];
    if (unassigned!.ok) {
      expect((await accountRow(b)).organization_id).not.toBe(companyId);
      expect((await accountRow(a)).blocked_at).toBeNull();
    } else {
      expect((await accountRow(b)).organization_id).toBe(companyId);
      expect((await accountRow(a)).blocked_at).not.toBeNull();
    }
  });
});
