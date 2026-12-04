import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  type CustomerAccountCommandPort,
  type CustomerAccountMemberWritePort,
  type MembershipPort,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #2234 — `organization_role.delete` locks the Organization and its role
 * rows `for update`, then runs one `customer_account.change_role` child per
 * holder, each of which locks that holder's account row. A standalone
 * `change_role` locks the account row first and touches the role row only at
 * flush, through the composite foreign key's `for key share` on its target
 * role.
 *
 * When the standalone change moves a holder of the deleted role to the role
 * the deletion names as replacement, the two take the same two rows in
 * opposite orders. Both arrival orders are driven here: a test transaction
 * holds the holder's account row `for update` (the gate) until both Commands
 * are waiting — observed in `pg_stat_activity`, never by a sleep — and is then
 * released.
 *
 * Every write that changes an existing account's role — `change_role`,
 * `promote_organization_admin`, a move within or into an Organization, the
 * attach — is driven against the deletion the same way, as is a write *into*
 * the role being deleted, which must be refused `404`, never a foreign-key
 * violation.
 */
describe('organization_role.delete against a concurrent role write (issue #2234)', () => {
  let h: BackendServerHandle;
  let bus: CommandBus;
  let roles: {
    changeRole(input: { organizationId: string; customerAccountId: string; roleId: string }): Command<unknown>;
  };
  let accounts: CustomerAccountCommandPort;
  let membership: MembershipPort;
  let attach: CustomerAccountMemberWritePort;
  let roleService: {
    create(organizationId: string, body: { name: string; permissions: string[] }, language: 'en'): Promise<{ id: string; version: number }>;
    delete(
      organizationId: string,
      roleId: string,
      body: { expectedVersion: number; replacementRoleId?: string },
    ): Promise<unknown>;
  };

  const committed = () => h.em().fork();

  async function sql<T>(em: EntityManager, statement: string, params: unknown[] = []): Promise<T[]> {
    return (await em.execute(statement, params)) as T[];
  }

  const asWorker = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('test: role delete lock order', fn);

  async function company(): Promise<string> {
    const id = randomUUID();
    await sql(
      committed(),
      `insert into "organizations"
         ("id","name","tax_id","status","vat_status","registered_address","path","created_at","updated_at")
       values (?, 'Role delete lock order', ?, 'active', 'vat_payer', '{}'::jsonb, ?, now(), now())`,
      [id, `RD${id.replace(/-/g, '').slice(0, 12).toUpperCase()}`, `/${id}/`],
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

  async function account(organizationId: string, organizationRoleId: string): Promise<string> {
    const id = randomUUID();
    await sql(
      committed(),
      `insert into "customer_accounts"
         ("id","organization_id","email","password_hash","first_name","last_name","organization_role_id","created_at","updated_at")
       values (?, ?, ?, 'x', 'Ada', 'Holder', ?, now(), now())`,
      [id, organizationId, `${id.slice(0, 8)}-${randomUUID().slice(0, 4)}@role-delete-lock-order.example`, organizationRoleId],
    );
    return id;
  }

  async function heldRole(customerAccountId: string): Promise<string> {
    const [row] = await sql<{ organization_role_id: string }>(
      committed(),
      `select "organization_role_id" from "customer_accounts" where "id" = ?`,
      [customerAccountId],
    );
    return row!.organization_role_id;
  }

  async function roleExists(id: string): Promise<boolean> {
    return (await sql(committed(), `select 1 from "organization_roles" where "id" = ?`, [id])).length === 1;
  }

  /** The gate: an open transaction holding the account's row `for update` until `release()`. */
  async function gate(customerAccountId: string): Promise<{ release: () => Promise<void> }> {
    let taken!: () => void;
    const lockTaken = new Promise<void>((resolve) => (taken = resolve));
    let free!: () => void;
    const freed = new Promise<void>((resolve) => (free = resolve));
    const holder = committed().transactional(async (tem) => {
      await sql(tem, `select 1 from "customer_accounts" where "id" = ? for update`, [customerAccountId]);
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

  /** Polls `pg_stat_activity` until `n` of the Commands started are either waiting on a lock or settled. */
  async function untilWaitingOrDone(n: number, what: string, ...started: Tracked[]): Promise<void> {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const done = started.filter((t) => t.settled()).length;
      if (done + (await lockWaiters()) >= n) return;
      if (Date.now() > deadline) throw new Error(`never reached: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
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

  /** A company with a custom role held by one account; Member is the replacement. */
  async function fixture(): Promise<{ organizationId: string; custom: { id: string; version: number }; member: string; holder: string }> {
    const organizationId = await company();
    const custom = await asWorker(() =>
      roleService.create(organizationId, { name: `Doomed ${randomUUID().slice(0, 6)}`, permissions: [] }, 'en'),
    );
    const member = await roleId(organizationId, 'member');
    const holder = await account(organizationId, custom.id);
    return { organizationId, custom, member, holder };
  }

  const changeRole = (organizationId: string, customerAccountId: string, target: string): Tracked =>
    tracked(asWorker(() => bus.run(roles.changeRole({ organizationId, customerAccountId, roleId: target }))));

  const deleteRole = (organizationId: string, role: { id: string; version: number }, replacementRoleId: string): Tracked =>
    tracked(asWorker(() => roleService.delete(organizationId, role.id, { expectedVersion: role.version, replacementRoleId })));

  beforeAll(async () => {
    h = await setupBackendServer();
    bus = h.container.resolve<CommandBus>('commandBus');
    roles = h.container.resolve<typeof roles>('customerAccountRoleCommandPort');
    roleService = h.container.resolve<typeof roleService>('organizationRoleService');
    accounts = h.container.resolve<CustomerAccountCommandPort>('customerAccountCommandPort');
    membership = h.container.resolve<MembershipPort>('membershipPort');
    attach = h.container.resolve<CustomerAccountMemberWritePort>('customerAccountMemberWritePort');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /**
   * change_role arrives first: it queues on the holder's row, the deletion
   * locks the Organization and both role rows and its child queues behind it.
   * Released, the standalone change holds the holder and asks the replacement
   * role `for key share` (the foreign key) while the deletion holds that row
   * `for update` and asks for the holder.
   */
  it('a change_role of a holder to the replacement role, arriving first, and the role deletion settle without 40P01', async () => {
    const { organizationId, custom, member, holder } = await fixture();
    const held = await gate(holder);
    let changing: Tracked | undefined;
    let deleting: Tracked | undefined;
    try {
      changing = changeRole(organizationId, holder, member);
      await untilWaitingOrDone(1, 'the change_role waits on the gated holder', changing);
      deleting = deleteRole(organizationId, custom, member);
      await untilWaitingOrDone(2, 'the deletion is done or waiting', changing, deleting);
    } finally {
      await held.release();
    }

    const [changed, deleted] = await Promise.all([outcome(changing.promise), outcome(deleting.promise)]);
    // The change commits first; the deletion then finds no holder left.
    expect({ changed, deleted }).toEqual({ changed: { ok: true }, deleted: { ok: true } });
    expect(await heldRole(holder)).toBe(member);
    expect(await roleExists(custom.id)).toBe(false);
  });

  /**
   * The deletion arrives first: its child queues on the holder's row while it
   * holds the role rows; the standalone change queues behind it on the same
   * row and, released, finds the holder already moved. When the deletion moved
   * it to the change's own target, the change is already satisfied and is its
   * no-op (Phase 3, #2234 review); to any other role, it is refused `409
   * VERSION_CONFLICT`.
   */
  it.each([
    ['the replacement role: the change is its no-op', 'replacement' as const],
    ['another role: the change is refused 409 VERSION_CONFLICT', 'administrator' as const],
  ])('the role deletion, arriving first, and a change_role of a holder to %s', async (_name, targetKind) => {
    const { organizationId, custom, member, holder } = await fixture();
    const target = targetKind === 'replacement' ? member : await roleId(organizationId, 'administrator');
    const since = new Date();
    const held = await gate(holder);
    let changing: Tracked | undefined;
    let deleting: Tracked | undefined;
    try {
      deleting = deleteRole(organizationId, custom, member);
      await untilWaitingOrDone(1, 'the deletion’s child waits on the gated holder', deleting);
      changing = changeRole(organizationId, holder, target);
      await untilWaitingOrDone(2, 'the change_role is done or waiting', deleting, changing);
    } finally {
      await held.release();
    }

    const [deleted, changed] = await Promise.all([outcome(deleting.promise), outcome(changing.promise)]);
    expect({ deleted, changed }).toEqual({
      deleted: { ok: true },
      changed: targetKind === 'replacement' ? { ok: true } : { ok: false, statusCode: 409, code: ERROR_CODES.VERSION_CONFLICT },
    });
    expect(await heldRole(holder)).toBe(member);
    expect(await roleExists(custom.id)).toBe(false);
    // One role change recorded: the deletion's child; the standalone change recorded nothing.
    const [entries] = await sql<{ n: number }>(
      committed(),
      `select count(*)::int as n from "audit_log_entries"
        where "action" = 'customer_account.change_role' and "object_id" = ? and "acted_at" >= ?`,
      [organizationId, since],
    );
    expect(entries!.n).toBe(1);
  });

  /**
   * Control: the standalone change targets a role the deletion does not lock
   * (Administrator), so its foreign-key check does not wait on the deletion.
   */
  it('a change_role of a holder to a role the deletion does not lock, arriving first, settles without 40P01', async () => {
    const { organizationId, custom, member, holder } = await fixture();
    const administrator = await roleId(organizationId, 'administrator');
    const held = await gate(holder);
    let changing: Tracked | undefined;
    let deleting: Tracked | undefined;
    try {
      changing = changeRole(organizationId, holder, administrator);
      await untilWaitingOrDone(1, 'the change_role waits on the gated holder', changing);
      deleting = deleteRole(organizationId, custom, member);
      await untilWaitingOrDone(2, 'the deletion is done or waiting', changing, deleting);
    } finally {
      await held.release();
    }

    const [changed, deleted] = await Promise.all([outcome(changing.promise), outcome(deleting.promise)]);
    expect({ changed, deleted }).toEqual({ changed: { ok: true }, deleted: { ok: true } });
    expect(await heldRole(holder)).toBe(administrator);
    expect(await roleExists(custom.id)).toBe(false);
  });
  type RoleWrite = (organizationId: string, holder: string, target: string) => Promise<unknown>;

  /**
   * Every other writer of an existing account's role, arriving first with the
   * holder moved to the replacement while the deletion waits: both pass.
   */
  it.each([
    [
      'promote_organization_admin, with Administrator as the replacement',
      'administrator' as const,
      ((_organizationId, holder) => accounts.promoteToOrganizationAdmin(holder)) as RoleWrite,
    ],
    [
      'a move within the Organization to the replacement role',
      'member' as const,
      ((organizationId, holder, target) =>
        membership.changeOrganization({ customerAccountId: holder, organizationId, organizationRoleId: target, source: 'integration' })) as RoleWrite,
    ],
    [
      'an attach within the Organization to the replacement role',
      'member' as const,
      ((organizationId, holder, target) => attach.attachToOrganization(holder, organizationId, target)) as RoleWrite,
    ],
  ])('%s, arriving first, and the role deletion settle without 40P01', async (_name, replacementKind, write) => {
    const { organizationId, custom, holder } = await fixture();
    const replacement = await roleId(organizationId, replacementKind);
    const held = await gate(holder);
    let writing: Tracked | undefined;
    let deleting: Tracked | undefined;
    try {
      writing = tracked(asWorker(() => write(organizationId, holder, replacement)));
      await untilWaitingOrDone(1, 'the write waits on the gated holder', writing);
      deleting = deleteRole(organizationId, custom, replacement);
      await untilWaitingOrDone(2, 'the deletion is done or waiting', writing, deleting);
    } finally {
      await held.release();
    }

    const [written, deleted] = await Promise.all([outcome(writing.promise), outcome(deleting.promise)]);
    expect({ written, deleted }).toEqual({ written: { ok: true }, deleted: { ok: true } });
    expect(await heldRole(holder)).toBe(replacement);
    expect(await roleExists(custom.id)).toBe(false);
  });

  /**
   * A non-holder moved into the role being deleted, the deletion first: its
   * child waits on the gated holder; the change waits on the deletion and,
   * released, finds the role gone — `404`, not a foreign-key violation.
   */
  it('refuses a change_role into the role being deleted 404 when the deletion arrives first', async () => {
    const { organizationId, custom, member, holder } = await fixture();
    const other = await account(organizationId, member);
    const held = await gate(holder);
    let changing: Tracked | undefined;
    let deleting: Tracked | undefined;
    try {
      deleting = deleteRole(organizationId, custom, member);
      await untilWaitingOrDone(1, 'the deletion’s child waits on the gated holder', deleting);
      changing = changeRole(organizationId, other, custom.id);
      await untilWaitingOrDone(2, 'the change_role is done or waiting', deleting, changing);
    } finally {
      await held.release();
    }

    const [deleted, changed] = await Promise.all([outcome(deleting.promise), outcome(changing.promise)]);
    expect({ deleted, changed }).toEqual({
      deleted: { ok: true },
      changed: { ok: false, statusCode: 404, code: ERROR_CODES.NOT_FOUND },
    });
    expect(await heldRole(other)).toBe(member);
    expect(await roleExists(custom.id)).toBe(false);
  });

  /**
   * The same, the change first: it holds the Organization `for share` and
   * waits on the gated account; the deletion waits on the Organization, then
   * finds the account among the holders and moves it to the replacement.
   */
  it('moves a non-holder changed into the role being deleted to the replacement when the change arrives first', async () => {
    const { organizationId, custom, member } = await fixture();
    const other = await account(organizationId, member);
    const held = await gate(other);
    let changing: Tracked | undefined;
    let deleting: Tracked | undefined;
    try {
      changing = changeRole(organizationId, other, custom.id);
      await untilWaitingOrDone(1, 'the change_role waits on the gated account', changing);
      deleting = deleteRole(organizationId, custom, member);
      await untilWaitingOrDone(2, 'the deletion is done or waiting', changing, deleting);
    } finally {
      await held.release();
    }

    const [changed, deleted] = await Promise.all([outcome(changing.promise), outcome(deleting.promise)]);
    expect({ changed, deleted }).toEqual({ changed: { ok: true }, deleted: { ok: true } });
    expect(await heldRole(other)).toBe(member);
    expect(await roleExists(custom.id)).toBe(false);
  });

  /**
   * A move from another Organization into the role being deleted, the
   * deletion first: refused `404`, not a foreign-key violation.
   */
  it('refuses a move from another Organization into the role being deleted 404 when the deletion arrives first', async () => {
    const { organizationId, custom, member, holder } = await fixture();
    const elsewhere = await company();
    const mover = await account(elsewhere, await roleId(elsewhere, 'member'));
    const held = await gate(holder);
    let moving: Tracked | undefined;
    let deleting: Tracked | undefined;
    try {
      deleting = deleteRole(organizationId, custom, member);
      await untilWaitingOrDone(1, 'the deletion’s child waits on the gated holder', deleting);
      moving = tracked(
        asWorker(() =>
          membership.changeOrganization({ customerAccountId: mover, organizationId, organizationRoleId: custom.id, source: 'integration' }),
        ),
      );
      await untilWaitingOrDone(2, 'the move is done or waiting', deleting, moving);
    } finally {
      await held.release();
    }

    const [deleted, moved] = await Promise.all([outcome(deleting.promise), outcome(moving.promise)]);
    expect({ deleted, moved }).toEqual({
      deleted: { ok: true },
      moved: { ok: false, statusCode: 404, code: ERROR_CODES.NOT_FOUND },
    });
    const [row] = await sql<{ organization_id: string }>(committed(), `select "organization_id" from "customer_accounts" where "id" = ?`, [mover]);
    expect(row!.organization_id).toBe(elsewhere);
    expect(await roleExists(custom.id)).toBe(false);
  });
});
