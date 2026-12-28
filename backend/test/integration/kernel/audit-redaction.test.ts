import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { AUDIT_ERASED_MARKER } from '@endora-commerce/contracts';
import { AuditLogService, AuditRedactionService } from '@endora-commerce/platform/composition';
import { AUDIT_REDACTED_ACTION, type AuditRedactionInput } from '@endora-commerce/platform/kernel';
import { Migration20261228T065950CoreAuditCustomerNetworkIndex } from '@endora-commerce/platform/migrations';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #844 — `AuditRedactionService` against PostgreSQL.
 *
 * The unit file pins the algorithm on a stand-in table; this one pins what the
 * statements do to the real one: a `jsonb` rewrite by id in chunks of 500, a run
 * interrupted by a failing statement that the next run finishes with one marker
 * row in all, a row written while the run is under way caught by the top-up
 * pass, and the rows about any other object left byte-identical.
 *
 * Every row is inserted with fresh ids and deleted afterwards, so the shared
 * test database keeps nothing of it.
 */
describe('AuditRedactionService against PostgreSQL (issue #844)', () => {
  let db: TestDb;
  let redaction: AuditRedactionService;
  const written: string[] = [];

  beforeAll(async () => {
    db = await setupTestDb();
    const fork = (): EntityManager => db.orm.em.fork();
    redaction = new AuditRedactionService(fork, new AuditLogService(fork));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    const ids = written.splice(0);
    if (ids.length > 0) {
      await db.orm.em
        .fork()
        .execute(`delete from "audit_log_entries" where "object_id" in (${ids.map(() => '?').join(', ')})`, ids);
    }
  });

  afterAll(async () => {
    await db.close();
  });

  type WriteChunk = (this: unknown, ...args: unknown[]) => Promise<void>;
  /** The private one-statement write, which a case counts, fails or extends. */
  const writes = AuditRedactionService.prototype as unknown as { writeChunk: WriteChunk };

  function track(id: string): string {
    written.push(id);
    return id;
  }

  async function seed(
    objectType: string,
    objectId: string,
    count: number,
    extra: { actorCustomerAccountId?: string | null; action?: string } = {},
  ): Promise<void> {
    const em = db.orm.em.fork();
    for (let offset = 0; offset < count; offset += 500) {
      const n = Math.min(500, count - offset);
      const tuples: string[] = [];
      const params: unknown[] = [];
      for (let i = 0; i < n; i += 1) {
        tuples.push('(?, now(), ?, ?, ?, ?::jsonb, ?::jsonb, ?, ?, ?, ?)');
        params.push(
          randomUUID(),
          extra.action ?? 'customer_account.update_profile',
          objectType,
          objectId,
          JSON.stringify({ email: `before-${offset + i}@example.com` }),
          JSON.stringify({ email: `after-${offset + i}@example.com`, organizationId: objectId, status: 'active' }),
          '203.0.113.7',
          'Mozilla/5.0 (seeded)',
          extra.actorCustomerAccountId ?? null,
          `req-${offset + i}`,
        );
      }
      await em.execute(
        `insert into "audit_log_entries" ("id", "acted_at", "action", "object_type", "object_id",
           "state_before", "state_after", "ip_address", "user_agent", "actor_customer_account_id", "request_id")
         values ${tuples.join(', ')}`,
        params,
      );
    }
  }

  type Stored = {
    id: string;
    action: string;
    object_id: string;
    acted_at: string | Date;
    request_id: string | null;
    actor_customer_account_id: string | null;
    state_before: Record<string, unknown> | null;
    state_after: Record<string, unknown> | null;
    ip_address: string | null;
    user_agent: string | null;
  };

  async function rowsOf(objectId: string): Promise<Stored[]> {
    return db.orm.em
      .fork()
      .execute<Stored[]>(
        `select "id", "action", "object_id", "acted_at", "request_id", "actor_customer_account_id",
                "state_before", "state_after", "ip_address", "user_agent"
           from "audit_log_entries" where "object_id" = ? order by "id"`,
        [objectId],
      );
  }

  function run(input: AuditRedactionInput): ReturnType<AuditRedactionService['redact']> {
    return withSystemScope('test: audit redaction (issue #844)', () => redaction.redact(input));
  }

  function forSubject(subject: string, targets: AuditRedactionInput['targets']): AuditRedactionInput {
    return {
      reason: 'anonymization',
      subject: { objectType: 'customer_account', objectId: subject },
      subjectActorAccountId: subject,
      targets,
    };
  }

  it('rewrites 1,203 rows over three objects in place, keeping every column but the values', async () => {
    const subject = track(randomUUID());
    const org = track(randomUUID());
    const address = track(randomUUID());
    await seed('customer_account', subject, 600, { actorCustomerAccountId: subject });
    await seed('organization', org, 403);
    await seed('address', address, 200);
    const before = [...(await rowsOf(subject)), ...(await rowsOf(org)), ...(await rowsOf(address))];
    const update = vi.spyOn(writes, 'writeChunk');

    const result = await run(
      forSubject(subject, [
        { objectType: 'customer_account', objectIds: [subject] },
        { objectType: 'organization', objectIds: [org] },
        { objectType: 'address', objectIds: [address] },
      ]),
    );

    expect(result).toEqual({ rowsInScope: 1203, rowsChanged: 1203, markerWritten: true });
    expect(update).toHaveBeenCalledTimes(3);
    const after = [...(await rowsOf(subject)), ...(await rowsOf(org)), ...(await rowsOf(address))].filter(
      (r) => r.action !== AUDIT_REDACTED_ACTION,
    );
    expect(after).toHaveLength(1203);
    const text = JSON.stringify(after);
    expect(text).not.toMatch(/@example\.com/);
    for (const r of after) {
      expect(r.state_before).toEqual({ email: AUDIT_ERASED_MARKER });
      expect(r.state_after).toEqual({ email: AUDIT_ERASED_MARKER, organizationId: r.object_id, status: 'active' });
    }
    // The subject's own rows lose their IP and user agent; the organisation's
    // and the address's, written by nobody in particular, keep theirs.
    expect(after.filter((r) => r.object_id === subject).every((r) => r.ip_address === AUDIT_ERASED_MARKER && r.user_agent === AUDIT_ERASED_MARKER)).toBe(true);
    expect(after.filter((r) => r.object_id !== subject).every((r) => r.ip_address === '203.0.113.7')).toBe(true);
    // Action, actors, time, object and request are the record, and they stay.
    const keep = (r: Stored) => [r.id, r.action, r.object_id, String(r.acted_at), r.request_id, r.actor_customer_account_id];
    expect(after.map(keep).sort()).toEqual(before.map(keep).sort());
  });

  it('redacts 1,001 address and 1,001 retired-book ids in one call, under one marker row (issue #959)', async () => {
    const subject = track(randomUUID());
    const addresses = Array.from({ length: 1001 }, () => track(randomUUID()));
    const retired = Array.from({ length: 1001 }, () => track(randomUUID()));
    const em = db.orm.em.fork();
    for (const [objectType, ids] of [['address', addresses], ['customer_address', retired]] as const) {
      for (let offset = 0; offset < ids.length; offset += 500) {
        const slice = ids.slice(offset, offset + 500);
        await em.execute(
          `insert into "audit_log_entries" ("id", "acted_at", "action", "object_type", "object_id", "state_after")
           values ${slice.map(() => "(?, now(), 'address.update', ?, ?, ?::jsonb)").join(', ')}`,
          slice.flatMap((id) => [randomUUID(), objectType, id, JSON.stringify({ line1: 'Somewhere 1' })]),
        );
      }
    }

    const result = await run(
      forSubject(subject, [
        { objectType: 'address', objectIds: addresses },
        { objectType: 'customer_address', objectIds: retired },
      ]),
    );

    expect(result).toEqual({ rowsInScope: 2002, rowsChanged: 2002, markerWritten: true });
    const rewritten = await db.orm.em
      .fork()
      .execute<Array<{ n: string }>>(
        `select count(*) as n from "audit_log_entries" where "object_type" in ('address', 'customer_address')
           and "object_id" in (${[...addresses, ...retired].map(() => '?').join(', ')}) and "state_after" ->> 'line1' = ?`,
        [...addresses, ...retired, AUDIT_ERASED_MARKER],
      );
    expect(Number(rewritten[0]!.n)).toBe(2002);
    expect((await rowsOf(subject)).filter((r) => r.action === AUDIT_REDACTED_ACTION)).toHaveLength(1);
  });

  it('writes exactly one audit.redacted row, and a second run changes nothing', async () => {
    const subject = track(randomUUID());
    await seed('customer_account', subject, 3);

    await run(forSubject(subject, [{ objectType: 'customer_account', objectIds: [subject] }]));
    const once = await rowsOf(subject);
    const second = await run(forSubject(subject, [{ objectType: 'customer_account', objectIds: [subject] }]));

    expect(second).toEqual({ rowsInScope: 3, rowsChanged: 0, markerWritten: false });
    expect(await rowsOf(subject)).toEqual(once);
    const markers = once.filter((r) => r.action === AUDIT_REDACTED_ACTION);
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ actor_customer_account_id: null, state_before: null });
    expect(markers[0]!.state_after).toEqual({
      reason: 'anonymization',
      rowsInScope: 3,
      rowsChanged: 3,
      byObjectType: { customer_account: 3 },
      objectIds: { customer_account: [subject] },
    });
  });

  it('finishes a run interrupted after its first chunk, with one marker row in all', async () => {
    const subject = track(randomUUID());
    await seed('customer_account', subject, 1100);
    const original = writes.writeChunk;
    let calls = 0;
    vi.spyOn(writes, 'writeChunk').mockImplementation(
      async function (this: unknown, ...args: unknown[]) {
        calls += 1;
        if (calls === 2) throw new Error('injected: connection lost');
        return original.apply(this, args);
      },
    );

    await expect(run(forSubject(subject, [{ objectType: 'customer_account', objectIds: [subject] }]))).rejects.toThrow(
      'injected',
    );
    const midway = await rowsOf(subject);
    expect(midway.filter((r) => r.state_after?.['email'] === AUDIT_ERASED_MARKER)).toHaveLength(500);
    expect(midway.filter((r) => r.action === AUDIT_REDACTED_ACTION)).toHaveLength(0);

    vi.restoreAllMocks();
    const result = await run(forSubject(subject, [{ objectType: 'customer_account', objectIds: [subject] }]));

    expect(result).toEqual({ rowsInScope: 1100, rowsChanged: 600, markerWritten: true });
    const done = await rowsOf(subject);
    expect(done.filter((r) => r.action === AUDIT_REDACTED_ACTION)).toHaveLength(1);
    expect(JSON.stringify(done)).not.toMatch(/@example\.com/);
  });

  it('catches a row written while the run is under way', async () => {
    const subject = track(randomUUID());
    const org = track(randomUUID());
    await seed('customer_account', subject, 2);
    const original = writes.writeChunk;
    let injected = false;
    vi.spyOn(writes, 'writeChunk').mockImplementation(
      async function (this: unknown, ...args: unknown[]) {
        await original.apply(this, args);
        if (!injected) {
          injected = true;
          // A late write about the organisation, after the snapshot was taken.
          await seed('organization', org, 1);
        }
      },
    );

    const result = await run(
      forSubject(subject, [
        { objectType: 'customer_account', objectIds: [subject] },
        { objectType: 'organization', objectIds: [org] },
      ]),
    );

    expect(result).toEqual({ rowsInScope: 3, rowsChanged: 3, markerWritten: true });
    expect((await rowsOf(org))[0]!.state_after).toMatchObject({ email: AUDIT_ERASED_MARKER });
  });

  it('keeps the state of every row about another object byte-identical, and erases on it only what the subject caused (issue #3585)', async () => {
    const subject = track(randomUUID());
    const stranger = track(randomUUID());
    const order = track(randomUUID());
    await seed('customer_account', subject, 2);
    await seed('customer_account', stranger, 2);
    // A row the subject wrote about its own order: the actor is the subject,
    // the object is not a target.
    await seed('order', order, 2, { actorCustomerAccountId: subject, action: 'order.place' });
    const strangerBefore = await rowsOf(stranger);
    const orderBefore = await rowsOf(order);
    const orderStateBefore = await stateTextOf(order);

    await run({
      ...forSubject(subject, [{ objectType: 'customer_account', objectIds: [subject] }]),
      networkDetailsOutsideTargets: 'subject-caused',
    });

    expect(await rowsOf(stranger)).toEqual(strangerBefore);
    // The order's rows keep their state, action, object and time; the
    // subject's IP address and user agent on them are erased.
    expect(await rowsOf(order)).toEqual(
      orderBefore.map((r) => ({ ...r, ip_address: AUDIT_ERASED_MARKER, user_agent: AUDIT_ERASED_MARKER })),
    );
    expect(await stateTextOf(order)).toBe(orderStateBefore);
  });

  /** The stored `jsonb` text of every row's state, as PostgreSQL prints it. */
  async function stateTextOf(objectId: string): Promise<string> {
    const rows = await db.orm.em
      .fork()
      .execute<Array<{ t: string }>>(
        `select coalesce("state_before"::text, '') || '|' || coalesce("state_after"::text, '') as t
           from "audit_log_entries" where "object_id" = ? order by "id"`,
        [objectId],
      );
    return rows.map((r) => r.t).join('\n');
  }
});

/**
 * Issue #3585 — the rows a customer caused before the redaction learned to find
 * them: no actor at all (0.109.0 and earlier), the customer only in
 * `impersonated_customer_account_id`, an escape-hatch row naming it in its
 * state only, and its own Commands about objects that are not targets (0.111.0
 * to 0.116.0). One rule decides, on a target row and a row beyond the targets
 * alike, and on the rows beyond them only the IP address and the user agent
 * are rewritten.
 */
describe('AuditRedactionService — network details the subject caused (issue #3585)', () => {
  let db: TestDb;
  let redaction: AuditRedactionService;
  const rowIds: string[] = [];
  const fillTag = `fill-3585-${randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    db = await setupTestDb();
    const fork = (): EntityManager => db.orm.em.fork();
    redaction = new AuditRedactionService(fork, new AuditLogService(fork));
  });

  afterEach(async () => {
    const ids = rowIds.splice(0);
    const em = db.orm.em.fork();
    for (let offset = 0; offset < ids.length; offset += 1000) {
      const slice = ids.slice(offset, offset + 1000);
      await em.execute(`delete from "audit_log_entries" where "id" in (${slice.map(() => '?').join(', ')})`, slice);
    }
    await em.execute(`delete from "audit_log_entries" where "request_id" like ?`, [`${fillTag}%`]);
  });

  afterAll(async () => {
    await db.close();
  });

  interface Shape {
    action: string;
    objectType: string;
    objectId: string;
    actorAdminUserId?: string | null;
    actorCustomerAccountId?: string | null;
    impersonatedCustomerAccountId?: string | null;
    stateBefore?: Record<string, unknown> | null;
    stateAfter?: Record<string, unknown> | null;
    ipAddress?: string | null;
    userAgent?: string | null;
    requestId?: string | null;
  }

  type Stored = {
    id: string;
    action: string;
    object_type: string;
    object_id: string;
    acted_at: string | Date;
    actor_admin_user_id: string | null;
    actor_customer_account_id: string | null;
    impersonated_customer_account_id: string | null;
    request_id: string | null;
    state_text: string;
    ip_address: string | null;
    user_agent: string | null;
  };

  /** Rows as the old writers left them, in one statement per call. */
  async function insert(shapes: readonly Shape[]): Promise<string[]> {
    const ids = shapes.map(() => randomUUID());
    if (!shapes.length) return ids;
    const em = db.orm.em.fork();
    for (let offset = 0; offset < shapes.length; offset += 1000) {
      const slice = shapes.slice(offset, offset + 1000);
      await em.execute(
        `insert into "audit_log_entries" ("id", "acted_at", "action", "object_type", "object_id",
           "actor_admin_user_id", "actor_customer_account_id", "impersonated_customer_account_id",
           "state_before", "state_after", "ip_address", "user_agent", "request_id")
         values ${slice.map(() => '(?, now(), ?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?, ?, ?)').join(', ')}`,
        slice.flatMap((s, i) => [
          ids[offset + i],
          s.action,
          s.objectType,
          s.objectId,
          s.actorAdminUserId ?? null,
          s.actorCustomerAccountId ?? null,
          s.impersonatedCustomerAccountId ?? null,
          s.stateBefore == null ? null : JSON.stringify(s.stateBefore),
          s.stateAfter == null ? null : JSON.stringify(s.stateAfter),
          s.ipAddress === undefined ? '203.0.113.9' : s.ipAddress,
          s.userAgent === undefined ? 'Mozilla/5.0 (seeded 3585)' : s.userAgent,
          s.requestId ?? null,
        ]),
      );
    }
    return ids;
  }

  async function seedTracked(shapes: readonly Shape[]): Promise<string[]> {
    const ids = await insert(shapes);
    rowIds.push(...ids);
    return ids;
  }

  async function byId(ids: readonly string[]): Promise<Stored[]> {
    return db.orm.em
      .fork()
      .execute<Stored[]>(
        `select "id", "action", "object_type", "object_id", "acted_at", "actor_admin_user_id",
                "actor_customer_account_id", "impersonated_customer_account_id", "request_id",
                coalesce("state_before"::text, '') || '|' || coalesce("state_after"::text, '') as "state_text",
                "ip_address", "user_agent"
           from "audit_log_entries" where "id" in (${ids.map(() => '?').join(', ')}) order by "id"`,
        [...ids],
      );
  }

  function run(input: AuditRedactionInput): ReturnType<AuditRedactionService['redact']> {
    return withSystemScope('test: audit redaction (issue #3585)', () => redaction.redact(input));
  }

  function optedIn(subject: string, personalOrg: string, targets: AuditRedactionInput['targets']): AuditRedactionInput {
    return {
      reason: 'anonymization',
      subject: { objectType: 'customer_account', objectId: subject },
      subjectActorAccountId: subject,
      subjectPersonalOrganizationId: personalOrg,
      networkDetailsOutsideTargets: 'subject-caused',
      targets,
    };
  }

  const HATCH_STATE = (actorId: string, organizationId: string | null) => ({
    scope: organizationId === null ? 'system' : 'organization',
    reason: 'customers: resolve the signed-in account across organizations',
    organizationId,
    module: 'customers',
    entryPoint: 'GET /api/v1/me',
    actor: { kind: 'customer', id: actorId, context: null },
    occurrences: 1,
  });

  it('erases the network details of 0.109.0- and 0.111.0–0.115.0-shaped rows the subject caused, and nothing else', async () => {
    const subject = randomUUID();
    const colleague = randomUUID();
    const stranger = randomUUID();
    const admin = randomUUID();
    const personalOrg = randomUUID();
    const companyOrg = randomUUID();
    const ids = await seedTracked([
      // 0 — 0.109.0: the default-preference writer named the customer as impersonated, no operator.
      { action: 'quick_order.default_preference.update', objectType: 'QuickOrderDefaultPreference', objectId: randomUUID(),
        impersonatedCustomerAccountId: subject, stateAfter: { scope: 'customer', scopeId: subject, mode: 'last_used', note: 'Prose 3585' } },
      // 1 — an escape-hatch row about no organization.
      { action: 'tenant.escape_hatch', objectType: 'tenant_scope', objectId: 'system', stateAfter: HATCH_STATE(subject, null) },
      // 2 — an escape-hatch row about the personal organization (a target).
      { action: 'tenant.escape_hatch', objectType: 'organization', objectId: personalOrg, stateAfter: HATCH_STATE(subject, personalOrg) },
      // 3, 4 — rows naming nobody on the subject's account.
      { action: 'customer_account.authentication_throttled', objectType: 'customer_account', objectId: subject, userAgent: null,
        stateAfter: { attempts: 5 } },
      { action: 'mfa.enabled', objectType: 'customer_account', objectId: subject, userAgent: null, stateAfter: { method: 'totp' } },
      // 5 — naming nobody on the personal organization: erased.
      { action: 'mfa.org_enforced', objectType: 'organization', objectId: personalOrg, userAgent: null, stateAfter: { enforced: true } },
      // 6 — naming nobody on a company organization, also named as a target: kept.
      { action: 'mfa.org_enforced', objectType: 'organization', objectId: companyOrg, userAgent: null, stateAfter: { enforced: true } },
      // 7 — 0.111.0 to 0.115.0: the subject's own Command about an order.
      { action: 'order.place', objectType: 'order', objectId: randomUUID(), actorCustomerAccountId: subject,
        stateAfter: { email: 'subject3585@example.test', total: 1.50, lines: [{ name: 'Free text 3585' }] } },
      // 8 — an operator's row impersonating the subject: the operator's address stays.
      { action: 'order.place', objectType: 'order', objectId: randomUUID(), actorAdminUserId: admin, impersonatedCustomerAccountId: subject,
        ipAddress: '198.51.100.3', userAgent: 'Operator console' },
      // 9 — an operator's row on the subject's account: kept.
      { action: 'customer_account.blocked', objectType: 'customer_account', objectId: subject, actorAdminUserId: admin,
        ipAddress: '198.51.100.3', userAgent: 'Operator console', stateAfter: { status: 'blocked' } },
      // 10 — a colleague in the same company on the subject's account: kept.
      { action: 'customer_account.profile_updated', objectType: 'customer_account', objectId: subject, actorCustomerAccountId: colleague,
        ipAddress: '192.0.2.10', stateAfter: { status: 'active' } },
    ]);
    // Another subject's rows of the same shapes: byte-identical.
    const strangerIds = await seedTracked([
      { action: 'quick_order.default_preference.update', objectType: 'QuickOrderDefaultPreference', objectId: randomUUID(),
        impersonatedCustomerAccountId: stranger, stateAfter: { scopeId: stranger } },
      { action: 'tenant.escape_hatch', objectType: 'tenant_scope', objectId: 'system', stateAfter: HATCH_STATE(stranger, null) },
      { action: 'order.place', objectType: 'order', objectId: randomUUID(), actorCustomerAccountId: stranger, stateAfter: { email: 'x@example.test' } },
      { action: 'customer_account.authentication_throttled', objectType: 'customer_account', objectId: stranger },
    ]);
    const before = await byId(ids);
    const strangerBefore = await byId(strangerIds);

    const result = await run(
      optedIn(subject, personalOrg, [
        { objectType: 'customer_account', objectIds: [subject] },
        { objectType: 'organization', objectIds: [personalOrg, companyOrg] },
      ]),
    );

    const after = await byId(ids);
    const at = (i: number) => after.find((r) => r.id === ids[i])!;
    const was = (i: number) => before.find((r) => r.id === ids[i])!;
    const E = AUDIT_ERASED_MARKER;
    // Beyond the targets: the network columns, and nothing else.
    for (const i of [0, 1, 7]) expect(at(i), `row ${i}`).toEqual({ ...was(i), ip_address: E, user_agent: E });
    // The escape-hatch reason and module are the state, and they stay.
    expect(at(1).state_text).toContain('"module": "customers"');
    expect(at(1).state_text).toContain('"reason": "customers: resolve the signed-in account across organizations"');
    // About a target: the state follows the target rule, the network details the one rule.
    expect([at(2).ip_address, at(2).user_agent]).toEqual([E, E]);
    for (const i of [3, 4, 5]) expect([at(i).ip_address, at(i).user_agent], `row ${i}`).toEqual([E, null]);
    expect([at(6).ip_address, at(6).user_agent]).toEqual(['203.0.113.9', null]);
    expect(at(8)).toEqual(was(8));
    expect([at(9).ip_address, at(9).user_agent]).toEqual(['198.51.100.3', 'Operator console']);
    expect([at(10).ip_address, at(10).user_agent]).toEqual(['192.0.2.10', 'Mozilla/5.0 (seeded 3585)']);
    // Action, object, actors, request and time stay on every row.
    const kept = (r: Stored) => [r.id, r.action, r.object_type, r.object_id, String(r.acted_at), r.actor_admin_user_id,
      r.actor_customer_account_id, r.impersonated_customer_account_id, r.request_id];
    expect(after.map(kept)).toEqual(before.map(kept));
    expect(await byId(strangerIds)).toEqual(strangerBefore);

    // Targets 2–6, 9 and 10, of which 6, 9 and 10 hold nothing to change; beyond them 0, 1 and 7.
    expect(result).toEqual({ rowsInScope: 7, rowsChanged: 7, markerWritten: true });
    const [marker] = await db.orm.em
      .fork()
      .execute<Array<{ id: string; state_after: Record<string, unknown> }>>(
        `select "id", "state_after" from "audit_log_entries" where "object_id" = ? and "action" = ?`,
        [subject, AUDIT_REDACTED_ACTION],
      );
    rowIds.push(marker!.id);
    expect(marker!.state_after).toMatchObject({ rowsInScope: 7, rowsChanged: 7, outsideTargets: { rowsInScope: 3, rowsChanged: 3 } });
  });

  it('catches a row beyond the targets written while the run is under way', async () => {
    const subject = randomUUID();
    const personalOrg = randomUUID();
    await seedTracked([{ action: 'mfa.enabled', objectType: 'customer_account', objectId: subject, stateAfter: { method: 'totp' } }]);
    const writes = AuditRedactionService.prototype as unknown as { writeChunk: (...args: unknown[]) => Promise<void> };
    const original = writes.writeChunk;
    let late: string | undefined;
    const spy = vi.spyOn(writes, 'writeChunk').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      await original.apply(this, args);
      if (late === undefined) {
        // After both snapshots: a Command the subject ran about an order.
        [late] = await seedTracked([{ action: 'order.place', objectType: 'order', objectId: randomUUID(), actorCustomerAccountId: subject }]);
      }
    });

    try {
      const result = await run(optedIn(subject, personalOrg, [
        { objectType: 'customer_account', objectIds: [subject] },
        { objectType: 'organization', objectIds: [personalOrg] },
      ]));
      expect(result).toEqual({ rowsInScope: 1, rowsChanged: 2, markerWritten: true });
    } finally {
      spy.mockRestore();
    }
    const [row] = await byId([late!]);
    expect([row!.ip_address, row!.user_agent]).toEqual([AUDIT_ERASED_MARKER, AUDIT_ERASED_MARKER]);
    rowIds.push(...(await db.orm.em.fork().execute<Array<{ id: string }>>(
      `select "id" from "audit_log_entries" where "object_id" = ? and "action" = ?`, [subject, AUDIT_REDACTED_ACTION],
    )).map((r) => r.id));
  });

  it('selects the rows beyond the targets through the partial index, its erased condition included, on a filled table', async () => {
    const subject = randomUUID();
    const personalOrg = randomUUID();
    // A filled table of the mix the writers leave: operators' rows, other
    // customers' rows, rows naming nobody, and rows already erased.
    const filler: Shape[] = [];
    for (let i = 0; i < 40_000; i += 1) {
      const requestId = `${fillTag}-${i}`;
      const kind = i % 10;
      if (kind < 6) filler.push({ action: 'product.update', objectType: 'product', objectId: randomUUID(), actorAdminUserId: randomUUID(), requestId });
      else if (kind < 8) filler.push({ action: 'order.place', objectType: 'order', objectId: randomUUID(), actorCustomerAccountId: randomUUID(), requestId });
      else if (kind < 9) filler.push({ action: 'customer_account.authentication_throttled', objectType: 'customer_account', objectId: randomUUID(), requestId });
      else filler.push({ action: 'order.place', objectType: 'order', objectId: randomUUID(), actorCustomerAccountId: subject, ipAddress: AUDIT_ERASED_MARKER, userAgent: AUDIT_ERASED_MARKER, requestId });
    }
    await insert(filler);
    await seedTracked([{ action: 'order.place', objectType: 'order', objectId: randomUUID(), actorCustomerAccountId: subject }]);
    await db.orm.em.fork().execute('analyze "audit_log_entries"');

    // The statement the service sends, as it sends it.
    const sent: Array<{ sql: string; params: unknown[] }> = [];
    const recording = new AuditRedactionService(() => {
      const em = db.orm.em.fork();
      const execute = em.execute.bind(em) as (...args: unknown[]) => Promise<unknown>;
      (em as unknown as { execute: (...args: unknown[]) => Promise<unknown> }).execute = (sql: unknown, params: unknown, ...rest: unknown[]) => {
        if (typeof sql === 'string' && sql.includes('coalesce(')) sent.push({ sql, params: (params as unknown[]) ?? [] });
        return execute(sql, params, ...rest);
      };
      return em;
    }, new AuditLogService(() => db.orm.em.fork()));
    await withSystemScope('test: audit redaction (issue #3585)', () =>
      recording.redact(optedIn(subject, personalOrg, [
        { objectType: 'customer_account', objectIds: [subject] },
        { objectType: 'organization', objectIds: [personalOrg] },
      ])),
    );
    rowIds.push(...(await db.orm.em.fork().execute<Array<{ id: string }>>(
      `select "id" from "audit_log_entries" where "object_id" = ? and "action" = ?`, [subject, AUDIT_REDACTED_ACTION],
    )).map((r) => r.id));
    expect(sent.length).toBeGreaterThan(0);

    // No `enable_seqscan = off`: the planner chooses the index on its own.
    const [explained] = await db.orm.em
      .fork()
      .execute<Array<{ 'QUERY PLAN': unknown }>>(`explain (format json) ${sent[0]!.sql}`, sent[0]!.params);
    const plan = explained!['QUERY PLAN'];
    const nodes: Array<Record<string, unknown>> = [];
    const walk = (node: Record<string, unknown>) => {
      nodes.push(node);
      for (const child of (node['Plans'] as Array<Record<string, unknown>> | undefined) ?? []) walk(child);
    };
    walk((plan as Array<{ Plan: Record<string, unknown> }>)[0]!.Plan);
    const onTable = nodes.filter((n) => n['Relation Name'] === 'audit_log_entries' || n['Index Name'] !== undefined);
    expect(onTable.some((n) => n['Index Name'] === 'audit_log_entries_customer_network_idx'), JSON.stringify(plan)).toBe(true);
    expect(nodes.some((n) => n['Node Type'] === 'Seq Scan'), JSON.stringify(plan)).toBe(false);
    // A partial index serves a query only when the query implies its predicate;
    // that predicate holds the erased condition.
    const [index] = await db.orm.em
      .fork()
      .execute<Array<{ indexdef: string }>>(`select "indexdef" from "pg_indexes" where "indexname" = 'audit_log_entries_customer_network_idx'`);
    expect(index!.indexdef).toContain(`'${AUDIT_ERASED_MARKER}'`);
    // And the subject's already erased rows were not selected at all.
    expect(await db.orm.em.fork().execute(`${sent[0]!.sql}`, sent[0]!.params)).toEqual([]);
  }, 120_000);

  async function migrationStatements(): Promise<string[]> {
    const migration = new Migration20261228T065950CoreAuditCustomerNetworkIndex(db.orm.em.getDriver(), db.orm.config);
    await migration.up();
    return migration.getQueries().map((query) => String(query));
  }

  it('the index migration hands the later migrations of its transaction the default lock_timeout', async () => {
    const statements = await migrationStatements();
    const readings = await db.orm.em
      .fork()
      .transactional(async (tx) => {
        const [before] = await tx.execute<Array<{ lock_timeout: string }>>('show lock_timeout');
        await tx.execute('drop index if exists "audit_log_entries_customer_network_idx"');
        for (const statement of statements) await tx.execute(statement);
        const [after] = await tx.execute<Array<{ lock_timeout: string }>>('show lock_timeout');
        throw Object.assign(new Error('rollback'), { readings: { before: before!.lock_timeout, after: after!.lock_timeout } });
      })
      .catch((error: { readings?: { before: string; after: string } }) => error.readings);
    expect(statements.some((statement) => /set local lock_timeout = '3s'/.test(statement))).toBe(true);
    expect(readings?.after).toBe(readings?.before);
  });

  it('the index migration is a no-op over an index an operator built beforehand, concurrently, under its name', async () => {
    const statements = await migrationStatements();
    const outcome = await db.orm.em
      .fork()
      .transactional(async (tx) => {
        const [present] = await tx.execute<Array<{ n: number }>>(
          `select count(*)::int as "n" from pg_indexes where indexname = 'audit_log_entries_customer_network_idx'`,
        );
        for (const statement of statements) await tx.execute(statement);
        throw Object.assign(new Error('rollback'), { outcome: { present: present!.n, ran: true } });
      })
      .catch((error: { outcome?: { present: number; ran: boolean }; message?: string }) => error.outcome ?? { failed: error.message });
    expect(outcome).toEqual({ present: 1, ran: true });
  });
});
