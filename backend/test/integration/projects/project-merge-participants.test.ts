import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { insertCompanyOrganization, mergeSql, seedRows } from '../../helpers/organization-merge-conformance.js';
import type { MergeStepInput } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectComposedProjectParticipant, mergeProject, organizationRoleHistory } from '../../helpers/project-merge-participants.js';
import { makeProjectMergeStructureCommand } from '../../../../packages/modules/projects/src/backend/commands/project-merge-structure.command.js';

/**
 * `specs/192-organization-merge/` US6, T081 — the Project host's own records
 * step (`projects.project.merge_reassign`, key `project-records`) over a real
 * database, held to `expectMergeParticipant` with batches smaller than the
 * rows: links, comments and their references move; an attachment of a file the
 * survivor already holds is dropped, the rest move; references naming the
 * loser name the survivor; read markers are carried (FR-094).
 */
describe('Project merge — the projects records step', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('moves the loser’s records to the survivor (conformance)', async () => {
    const organizationId = await insertCompanyOrganization(h, 'Project records');
    const reader = randomUUID();
    const sharedAsset = randomUUID();
    const outcome = await expectComposedProjectParticipant(h, {
      moduleId: 'projects',
      key: 'project-records',
      action: 'projects.project.merge_reassign',
      batchSize: 3,
      seed: async ({ survivorId, loserId }) => {
        const commentId = randomUUID();
        await seedRows(h, [
          // Both hold the Organization (the structure step's union).
          [`insert into "project_organizations" ("project_id","organization_id") values (?, ?), (?, ?)`, [survivorId, organizationId, loserId, organizationId]],
          [
            `insert into "project_links" ("id","project_id","record_kind","record_id","organization_id") values (?, ?, 'order', ?, ?)`,
            [randomUUID(), loserId, randomUUID(), organizationId],
          ],
          [
            `insert into "project_comments" ("id","project_id","kind","body","author_admin_user_id","created_at") values (?, ?, 'message', 'S192R-one', ?, now() - interval '2 days')`,
            [commentId, loserId, reader],
          ],
          [
            `insert into "project_comments" ("id","project_id","kind","body","author_admin_user_id","created_at") values (?, ?, 'note', 'S192R-two', ?, now() - interval '1 day')`,
            [randomUUID(), loserId, reader],
          ],
          [
            `insert into "project_references" ("id","project_id","source_kind","source_id","target_type","target_id") values (?, ?, 'comment', ?, 'order', ?)`,
            [randomUUID(), loserId, commentId, randomUUID()],
          ],
          // The loser's description reference stays with it.
          [
            `insert into "project_references" ("id","project_id","source_kind","source_id","target_type","target_id") values (?, ?, 'description', null, 'order', ?)`,
            [randomUUID(), loserId, randomUUID()],
          ],
          // The survivor's description mentions the loser.
          [
            `insert into "project_references" ("id","project_id","source_kind","source_id","target_type","target_id") values (?, ?, 'description', null, 'project', ?)`,
            [randomUUID(), survivorId, loserId],
          ],
          // One file both hold, one only the loser holds.
          [
            `insert into "project_attachments" ("id","project_id","asset_id","added_by_admin_user_id","added_at") values (?, ?, ?, ?, now()), (?, ?, ?, ?, now()), (?, ?, ?, ?, now())`,
            [randomUUID(), survivorId, sharedAsset, reader, randomUUID(), loserId, sharedAsset, reader, randomUUID(), loserId, randomUUID(), reader],
          ],
          // A reader of the loser's thread, behind on the survivor's.
          [
            `insert into "project_message_reads" ("project_id","admin_user_id","last_read_at") values (?, ?, now() - interval '3 days'), (?, ?, now())`,
            [survivorId, reader, loserId, reader],
          ],
        ]);
      },
      snapshot: async ({ survivorId, loserId }) => ({
        links: await mergeSql(h, `select "id","project_id" from "project_links" where "project_id" in (?, ?) order by "id"`, [survivorId, loserId]),
        comments: await mergeSql(h, `select "id","project_id" from "project_comments" where "project_id" in (?, ?) order by "id"`, [survivorId, loserId]),
        attachments: await mergeSql(h, `select "id","project_id","asset_id" from "project_attachments" where "project_id" in (?, ?) order by "id"`, [
          survivorId,
          loserId,
        ]),
        references: await mergeSql(
          h,
          `select "id","project_id","target_id" from "project_references" where "project_id" in (?, ?) or "target_id" in (?, ?) order by "id"`,
          [survivorId, loserId, survivorId, loserId],
        ),
        reads: await mergeSql(h, `select "project_id","admin_user_id" from "project_message_reads" where "project_id" in (?, ?) order by 1, 2`, [
          survivorId,
          loserId,
        ]),
      }),
      failOn: { table: 'project_comments', on: 'UPDATE', when: (loserId) => `OLD."project_id" = '${loserId}'` },
    });
    // 1 link + 2 comments + 1 comment reference + 2 attachments (1 dropped, 1 moved) + 1 target reference + 1 read marker.
    expect(outcome.moved).toBe(8);
    const attachments = await mergeSql<Array<{ project_id: string; asset_id: string }>>(
      h,
      `select "project_id","asset_id" from "project_attachments" where "project_id" in (?, ?)`,
      [outcome.survivorId, outcome.loserId],
    );
    expect(attachments.every((row) => row.project_id === outcome.survivorId)).toBe(true);
    expect(attachments.filter((row) => row.asset_id === sharedAsset)).toHaveLength(1);
    const [description] = await mergeSql<Array<{ n: number }>>(
      h,
      `select count(*)::int as "n" from "project_references" where "project_id" = ? and "source_kind" = 'description'`,
      [outcome.loserId],
    );
    expect(description!.n).toBe(1);
    const [read] = await mergeSql<Array<{ caught_up: boolean }>>(
      h,
      `select s."last_read_at" >= l."last_read_at" as "caught_up" from "project_message_reads" s
         join "project_message_reads" l on l."admin_user_id" = s."admin_user_id" and l."project_id" = ?
        where s."project_id" = ? and s."admin_user_id" = ?`,
      [outcome.loserId, outcome.survivorId, reader],
    );
    expect(read!.caught_up).toBe(true);
    await mergeSql(h, `delete from "project_links" where "project_id" in (?, ?)`, [outcome.survivorId, outcome.loserId]);
    await mergeSql(h, `delete from "projects" where "id" in (?, ?)`, [outcome.survivorId, outcome.loserId]);
  });
  /**
   * `specs/223-project-value-and-parties/` FR-035 — the host's structure step
   * (`projects.project.merge.structure`): an Organization both Projects name keeps
   * the survivor's role, and an empty one is filled from the duplicate's; one only
   * the duplicate names joins with its role. Batches of one, until a batch moves
   * nothing; a run after that changes nothing. Each role the survivor comes to
   * hold is one entry in its history with the role's name (FR-034). The Stage map is handed in as
   * written already, so the step does its sets only.
   */
  it('the structure step carries the duplicate’s roles without replacing the survivor’s (FR-035)', async () => {
    const survivorId = await mergeProject(h, 'Role survivor');
    const loserId = await mergeProject(h, 'Role loser');
    const [both, filled, joined] = (await Promise.all(
      ['Both', 'Filled', 'Joined'].map((name) => insertCompanyOrganization(h, `Role ${name}`)),
    )) as [string, string, string];
    const [kept, carried] = [randomUUID(), randomUUID()];
    await mergeSql(
      h,
      `insert into "project_organization_roles" ("id","code","default_name","position") values (?, ?, ?, 10), (?, ?, ?, 20)`,
      [kept, `kept_${kept.slice(0, 8)}`, `Kept ${kept.slice(0, 8)}`, carried, `carried_${carried.slice(0, 8)}`, `Carried ${carried.slice(0, 8)}`],
    );
    await mergeSql(
      h,
      `insert into "project_organizations" ("project_id","organization_id","role_id") values
         (?, ?, ?), (?, ?, null),
         (?, ?, ?), (?, ?, ?), (?, ?, ?)`,
      [survivorId, both, kept, survivorId, filled, loserId, both, carried, loserId, filled, carried, loserId, joined, carried],
    );
    const recordMerge = (() => ({
      hostContextWithin: async () => ({ stageMap: {} }),
      setHostContext: async () => undefined,
    })) as unknown as Parameters<typeof makeProjectMergeStructureCommand>[0]['recordMerge'];
    const bus = (h.container.cradle as unknown as { commandBus: CommandBus }).commandBus;
    const batch = () =>
      withSystemScope('test: project merge structure', () =>
        bus.run(makeProjectMergeStructureCommand({ recordMerge }, { survivorId, loserId, mergeId: randomUUID(), batchSize: 1 } as MergeStepInput)),
      );
    const moved: number[] = [];
    for (let run = 0; run < 10; run += 1) {
      const { moved: count } = await batch();
      moved.push(count);
      if (count === 0) break;
    }
    // The Organization that joins, then the role filled: one each.
    expect(moved).toEqual([1, 1, 0]);
    const roles = await mergeSql<Array<{ organization_id: string; role_id: string | null }>>(
      h,
      `select "organization_id","role_id" from "project_organizations" where "project_id" = ?`,
      [survivorId],
    );
    expect(Object.fromEntries(roles.map((row) => [row.organization_id, row.role_id]))).toEqual({
      [both]: kept,
      [filled]: carried,
      [joined]: carried,
    });
    expect((await batch()).moved).toBe(0);
    // FR-034: each role the survivor's Organizations came to hold is in its history once, named as
    // it was then; the role the survivor kept is not, and the batch that found nothing added nothing.
    const carriedName = `Carried ${carried.slice(0, 8)}`;
    expect(await organizationRoleHistory(h, survivorId)).toEqual(
      [filled, joined].sort().map((organizationId) => ({ organizationId, before: null, after: carried, name: carriedName })),
    );
    await mergeSql(h, `delete from "projects" where "id" in (?, ?)`, [survivorId, loserId]);
    await mergeSql(h, `delete from "project_organization_roles" where "id" in (?, ?)`, [kept, carried]);
  });
});
