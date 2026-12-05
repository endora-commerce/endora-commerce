import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT,
  recordMergeScopeReason,
  type CustomerAccountRoleCommandPort,
  type MembershipPort,
  type OrganizationRoleReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus, Command } from '@endora-commerce/platform/commands';
import type { RecordMergeService } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { insertOrganizationPair } from '../../helpers/organization-merge-conformance.js';
import { CustomerAccountMergeParticipant } from '../../../../packages/modules/customer_accounts/src/backend/merge/organization-merge-participant.js';
// The process's frozen set, at the platform's build output as the server loads
// it (the precedent is `helpers/channel-bridges.ts`): not on the tenancy
// barrel, and the defence-in-depth case below needs a process that has not
// learnt the freeze yet.
import { mergeFreezeState } from '../../../../packages/platform/dist/tenancy/merge-freeze.js';

/**
 * Issue #2239 — can an Organization merge demote the surviving Organization's
 * last active Administrator? The mode `merge` of
 * `customer_account.organization.change` skips the last-administrator refusal
 * by design (its source is archived, not depleted), so the question is
 * whether a merge ever changes the role of an account that is already a
 * member of the survivor.
 */
describe('Organization merge — the survivor keeps an active Administrator (#2239)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const cradle = () =>
    h.container.cradle as unknown as {
      commandBus: Pick<CommandBus, 'run'>;
      membershipPort: MembershipPort;
      customerAccountRoleCommandPort: CustomerAccountRoleCommandPort;
      organizationRoleReadPort: OrganizationRoleReadPort;
      recordMergeService: RecordMergeService;
    };

  const sql = <T = unknown>(statement: string, params: unknown[] = []): Promise<T> =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;

  async function roles(organizationId: string): Promise<{ administrator: string; member: string }> {
    const rows = await sql<Array<{ id: string; kind: 'administrator' | 'member' }>>(
      `select "id","kind" from "organization_roles" where "organization_id" = ? and "kind" in ('administrator','member')`,
      [organizationId],
    );
    const of = (kind: string) => rows.find((row) => row.kind === kind)!.id;
    return { administrator: of('administrator'), member: of('member') };
  }

  async function account(organizationId: string, roleId: string): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "customer_accounts" ("id","organization_id","email","password_hash","first_name","last_name","organization_role_id","created_at","updated_at")
       values (?, ?, ?, 'x', 'Merge', 'Survivor', ?, now(), now())`,
      [id, organizationId, `survivor-admin-${id}@example.test`, roleId],
    );
    return id;
  }

  /** The Organization's active Administrators: not removed, not blocked. */
  async function activeAdministrators(organizationId: string): Promise<string[]> {
    const rows = await sql<Array<{ id: string }>>(
      `select a."id" from "customer_accounts" a
         join "organization_roles" r on r."id" = a."organization_role_id"
        where a."organization_id" = ? and r."kind" = 'administrator'
          and a."deleted_at" is null and a."blocked_at" is null
        order by a."id"`,
      [organizationId],
    );
    return rows.map((row) => row.id);
  }

  async function row(id: string): Promise<{ organization_id: string; organization_role_id: string }> {
    const [found] = await sql<Array<{ organization_id: string; organization_role_id: string }>>(
      `select "organization_id","organization_role_id" from "customer_accounts" where "id" = ?`,
      [id],
    );
    return found!;
  }

  /**
   * The whole merge, as an operator starts it and the platform's runner drives
   * it: the participant reads only the loser's accounts
   * (`organization-merge-participant.ts`, `where "organization_id" = loser`),
   * and the role map maps the loser's roles onto the survivor's, so the
   * survivor's own sole Administrator is never written.
   */
  it('a completed merge leaves the survivor’s sole Administrator untouched, whatever the loser’s roles map to', async () => {
    const ids = await insertOrganizationPair(h);
    const survivorRoles = await roles(ids.survivorId);
    const loserRoles = await roles(ids.loserId);
    const survivorAdmin = await account(ids.survivorId, survivorRoles.administrator);
    const survivorMember = await account(ids.survivorId, survivorRoles.member);
    // A loser without an Administrator of its own: every loser member maps to the survivor's Member.
    await account(ids.loserId, loserRoles.member);
    await account(ids.loserId, loserRoles.member);

    const start = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${ids.survivorId}/merges`,
      cookies: { b2b_session: 'stub-admin-session' },
      payload: { loserId: ids.loserId, acknowledgeIrreversible: true },
    });
    expect(start.statusCode, start.body).toBe(202);
    const mergeId: string = start.json().data.id;
    await h.recordMergeRuntime.run(mergeId);
    expect((await cradle().recordMergeService.get(mergeId))?.state).toBe('completed');

    expect(await row(survivorAdmin)).toEqual({ organization_id: ids.survivorId, organization_role_id: survivorRoles.administrator });
    expect(await row(survivorMember)).toEqual({ organization_id: ids.survivorId, organization_role_id: survivorRoles.member });
    expect(await activeAdministrators(ids.survivorId)).toEqual([survivorAdmin]);
    // No merge Command was ever run on a survivor account.
    const touched = await sql<Array<{ object_id: string }>>(
      `select "object_id" from "audit_log_entries" where "state_after" ->> 'mergeId' = ? and "object_id" in (?, ?)`,
      [mergeId, survivorAdmin, survivorMember],
    );
    expect(touched).toEqual([]);
  }, 120_000);

  /**
   * The window between the participant's batch read and its per-account
   * Command. The participant reads a batch of the loser's accounts unlocked,
   * then runs one Command per account; meanwhile an operator moves one of them
   * (a loser *Member*) into the survivor. Since issue #2294 the freeze holds a
   * write that moves a row **off** the frozen loser, not only one that names
   * it (`specs/192-organization-merge/research-2294.md` D2): the operator's
   * move is refused `409 RECORD_MERGE_IN_PROGRESS`, so the account is still
   * the loser's when the batch's Command runs, and the merge moves it with the
   * mapped role. The survivor's Administrator is never written.
   */
  it('an operator moving an account off the frozen loser while its merge batch is in flight is refused, and the merge moves it (#2294)', async () => {
    const ids = await insertOrganizationPair(h);
    const survivorRoles = await roles(ids.survivorId);
    const loserRoles = await roles(ids.loserId);
    const survivorAdmin = await account(ids.survivorId, survivorRoles.administrator);
    const raced = await account(ids.loserId, loserRoles.member);

    const merge = await beginRunning(ids);

    const announced: Array<{ customerAccountId: string; mode: string }> = [];
    const off = h.eventBus.on(CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT, (payload) => {
      announced.push(payload as never);
    });
    let operatorRefusal: unknown;
    const participant = racingParticipant(raced, async () => {
      try {
        await withSystemScope('integration: concurrent operator', () =>
          cradle().membershipPort.changeOrganization({
            customerAccountId: raced,
            organizationId: ids.survivorId,
            organizationRoleId: survivorRoles.member,
            source: 'integration',
          }),
        );
      } catch (error) {
        operatorRefusal = error;
      }
    });

    let outcome: unknown;
    try {
      outcome = await applyBatch(participant, merge.id, ids, loserRoles, survivorRoles);
    } finally {
      off();
    }

    expect(operatorRefusal).toMatchObject({ statusCode: 409, code: 'RECORD_MERGE_IN_PROGRESS', details: { mergeId: merge.id } });
    expect(outcome).toEqual({ moved: 1 });
    expect(await row(raced)).toEqual({ organization_id: ids.survivorId, organization_role_id: survivorRoles.member });
    expect(await row(survivorAdmin)).toEqual({ organization_id: ids.survivorId, organization_role_id: survivorRoles.administrator });
    expect(await activeAdministrators(ids.survivorId)).toEqual([survivorAdmin]);
    // The refused move recorded and announced nothing; the merge's own move did, with its id.
    const moveEntries = await sql<Array<{ object_id: string }>>(
      `select "object_id" from "audit_log_entries" where "action" = 'customer_account.organization.change' and "object_id" = ? and "state_after" ->> 'mode' = 'move'`,
      [raced],
    );
    expect(moveEntries).toEqual([]);
    expect(announced.filter((event) => event.customerAccountId === raced && event.mode === 'move')).toEqual([]);
    expect(announced.filter((event) => event.customerAccountId === raced && event.mode === 'merge')).toHaveLength(1);
  }, 120_000);

  /**
   * #2239's local fix, as defence in depth: the same race, with the
   * operator's writes made from a process that has not yet learnt the freeze
   * (the pub/sub window, research-2294 open question 3, accepted). The
   * operator moves the account into the survivor, promotes it there to
   * Administrator and demotes the survivor's previous Administrator — the last
   * write passes its guard because another Administrator exists. The mode
   * `merge` accepts an account already in the survivor
   * (`fromOrganizationId === input.organizationId`); since the fix
   * (membership-merge-mode §2 point 3) such an account is done: the merge
   * leaves it as the operator left it, and records and announces nothing for
   * it, so it never writes the role the batch read mapped.
   */
  it('an account moved into the survivor and promoted by a process that has not learnt the freeze is not demoted below the last Administrator', async () => {
    const ids = await insertOrganizationPair(h);
    const survivorRoles = await roles(ids.survivorId);
    const loserRoles = await roles(ids.loserId);
    const survivorAdmin = await account(ids.survivorId, survivorRoles.administrator);
    const raced = await account(ids.loserId, loserRoles.member);

    const merge = await beginRunning(ids);

    const announced: Array<{ customerAccountId: string; mode: string }> = [];
    const off = h.eventBus.on(CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT, (payload) => {
      announced.push(payload as never);
    });
    const operatorWrites: string[] = [];
    const run = <T>(command: unknown) => cradle().commandBus.run(command as Command<T>);
    const participant = racingParticipant(raced, async () => {
      // This process has not received `b2b:record-merge:changed` yet.
      mergeFreezeState.unfreeze('organization', ids.loserId);
      try {
        await withSystemScope('integration: concurrent operator', async () => {
          await cradle().membershipPort.changeOrganization({
            customerAccountId: raced,
            organizationId: ids.survivorId,
            organizationRoleId: survivorRoles.member,
            source: 'integration',
          });
          operatorWrites.push('moved');
          await run(
            cradle().customerAccountRoleCommandPort.changeRole({
              organizationId: ids.survivorId,
              customerAccountId: raced,
              roleId: survivorRoles.administrator,
            }),
          );
          operatorWrites.push('promoted');
          await run(
            cradle().customerAccountRoleCommandPort.changeRole({
              organizationId: ids.survivorId,
              customerAccountId: survivorAdmin,
              roleId: survivorRoles.member,
            }),
          );
          operatorWrites.push('demoted');
        });
      } finally {
        mergeFreezeState.freeze('organization', ids.loserId, merge.id);
      }
    });

    let outcome: unknown;
    try {
      outcome = await applyBatch(participant, merge.id, ids, loserRoles, survivorRoles);
    } catch (error) {
      outcome = error;
    } finally {
      off();
    }

    expect(operatorWrites).toEqual(['moved', 'promoted', 'demoted']);
    // The raced account was the batch's only one, and the merge did not move it.
    expect(outcome).toEqual({ moved: 0 });
    expect(await row(survivorAdmin)).toEqual({ organization_id: ids.survivorId, organization_role_id: survivorRoles.member });
    expect(await row(raced)).toEqual({ organization_id: ids.survivorId, organization_role_id: survivorRoles.administrator });
    expect(await activeAdministrators(ids.survivorId)).toEqual([raced]);
    // Nothing recorded or announced for it in the mode merge; the operator's move has its own entry.
    const mergeEntries = await sql<Array<{ object_id: string }>>(
      `select "object_id" from "audit_log_entries" where "action" = 'customer_account.organization.change' and "object_id" = ? and "state_after" ->> 'mode' = 'merge'`,
      [raced],
    );
    expect(mergeEntries).toEqual([]);
    expect(announced.filter((event) => event.customerAccountId === raced && event.mode === 'merge')).toEqual([]);
    expect(announced.filter((event) => event.customerAccountId === raced && event.mode === 'move')).toHaveLength(1);
  }, 120_000);

  /** A participant whose per-account Command for `raced` is preceded, once, by `operator`. */
  function racingParticipant(raced: string, operator: () => Promise<void>): CustomerAccountMergeParticipant {
    let raceRun = false;
    return new CustomerAccountMergeParticipant({
      emFactory: () => h.em(),
      roles: cradle().organizationRoleReadPort,
      changeOrganization: async (input) => {
        if (input.customerAccountId === raced && !raceRun) {
          raceRun = true;
          await operator();
        }
        const result = await cradle().commandBus.run(cradle().membershipPort.changeCommand(input) as unknown as Command<{ changed: boolean }>);
        return { changed: result.changed };
      },
    });
  }

  function applyBatch(
    participant: CustomerAccountMergeParticipant,
    mergeId: string,
    ids: { survivorId: string; loserId: string },
    loserRoles: { administrator: string; member: string },
    survivorRoles: { administrator: string; member: string },
  ) {
    return withSystemScope(recordMergeScopeReason(mergeId), () =>
      participant.applyBatch({
        mergeId,
        hostType: 'organization',
        survivorId: ids.survivorId,
        loserId: ids.loserId,
        hostContext: { roleMap: { [loserRoles.administrator]: survivorRoles.administrator, [loserRoles.member]: survivorRoles.member } },
        batchSize: 50,
      }),
    );
  }

  /**
   * The re-run the survivor branch of the mode `merge` exists for: the merge's
   * own move of an account committed, but its step was not recorded. A second
   * batch does not read the account again (it no longer names the loser), and
   * a direct merge-mode Command for it answers its no-op — one audit entry in
   * total.
   */
  it('a re-run after the merge’s own move committed is a no-op, with one audit entry in total', async () => {
    const ids = await insertOrganizationPair(h);
    const survivorRoles = await roles(ids.survivorId);
    const loserRoles = await roles(ids.loserId);
    await account(ids.survivorId, survivorRoles.administrator);
    const member = await account(ids.loserId, loserRoles.member);
    const merge = await beginRunning(ids);
    const input = {
      mergeId: merge.id,
      hostType: 'organization' as const,
      survivorId: ids.survivorId,
      loserId: ids.loserId,
      hostContext: { roleMap: { [loserRoles.administrator]: survivorRoles.administrator, [loserRoles.member]: survivorRoles.member } },
      batchSize: 50,
    };
    const participant = new CustomerAccountMergeParticipant({
      emFactory: () => h.em(),
      roles: cradle().organizationRoleReadPort,
      changeOrganization: async (change) => {
        const result = await cradle().commandBus.run(cradle().membershipPort.changeCommand(change) as unknown as Command<{ changed: boolean }>);
        return { changed: result.changed };
      },
    });
    const inMerge = <T>(call: () => Promise<T>) => withSystemScope(recordMergeScopeReason(merge.id), call);

    expect(await inMerge(() => participant.applyBatch(input))).toEqual({ moved: 1 });
    // The step's record was lost: the runner runs the batch again.
    expect(await inMerge(() => participant.applyBatch(input))).toEqual({ moved: 0 });
    const again = await inMerge(() =>
      cradle().membershipPort.changeOrganization({
        customerAccountId: member,
        organizationId: ids.survivorId,
        organizationRoleId: survivorRoles.member,
        source: 'record_merge',
        merge: { mergeId: merge.id, fromOrganizationId: ids.loserId },
      }),
    );
    expect(again).toMatchObject({ changed: false, mode: 'merge', toOrganizationId: ids.survivorId });
    expect(await row(member)).toEqual({ organization_id: ids.survivorId, organization_role_id: survivorRoles.member });
    const entries = await sql<Array<{ object_id: string }>>(
      `select "object_id" from "audit_log_entries" where "action" = 'customer_account.organization.change' and "state_after" ->> 'mergeId' = ?`,
      [merge.id],
    );
    expect(entries.map((entry) => entry.object_id)).toEqual([member]);
  }, 120_000);

  /** A running merge between the pair, recorded and announced as the start route does (the loser frozen). */
  async function beginRunning(ids: { survivorId: string; loserId: string }) {
    const record = await h
      .em()
      .fork()
      .transactional((tx) =>
        cradle().recordMergeService.begin(tx as never, {
          hostType: 'organization',
          survivorId: ids.survivorId,
          loserId: ids.loserId,
          fieldChoices: {},
          customFieldChoices: {},
          actor: { kind: 'system', actorAdminUserId: null, impersonatedCustomerAccountId: null },
          source: null,
        }),
      );
    await cradle().recordMergeService.announce(record.id);
    return record;
  }
});
