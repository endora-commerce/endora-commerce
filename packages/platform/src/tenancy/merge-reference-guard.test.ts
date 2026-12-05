import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventArgs } from '@mikro-orm/core';
import { recordMergeScopeReason } from '@endora-commerce/contracts';
import { withSystemScope } from './escape-hatch.js';
import { mergeFreezeState } from './merge-freeze.js';
import { MergeReferenceGuardSubscriber, assertMergeWritable, mergeReferenceGuard } from './merge-reference-guard.js';

/**
 * `specs/192-organization-merge/` FR-047 — the freeze over every declared
 * reference, not only `@OrgScoped` `organizationId`: a `@GlobalEntity` row, an
 * id array, a text key and a Project reference naming a frozen or archived
 * record are refused on the ORM flush, and a module's own SQL asks
 * {@link assertMergeWritable} first.
 */

const LOSER = '00000000-0000-4000-8000-000000047a01';
const SURVIVOR = '00000000-0000-4000-8000-000000047a02';
const MERGE = '00000000-0000-4000-8000-000000047a03';
const OTHER = '00000000-0000-4000-8000-000000047a04';

class Promotion {
  organizationId: string | null = null;
  name = 'p';
}
class Scope {
  allowedOrganizationIds: string[] = [];
}
class Counter {
  scopeKey = '';
}
class TaskRow {
  contextType = 'project';
  contextId = '';
}
class Log {
  organizationId: string | null = null;
}

function args(entity: object, changed?: Record<string, unknown>, originalEntity?: Record<string, unknown>): EventArgs<object> {
  return {
    entity,
    meta: { className: entity.constructor.name },
    ...(changed ? { changeSet: { payload: changed, ...(originalEntity ? { originalEntity } : {}) } } : {}),
  } as unknown as EventArgs<object>;
}

describe('the merge reference guard', () => {
  const guard = new MergeReferenceGuardSubscriber();

  mergeReferenceGuard.use(() => [
    {
      host: 'organization',
      references: [
        { entity: 'Promotion', property: 'organizationId', disposition: 're_point' },
        { entity: 'Scope', property: 'allowedOrganizationIds', disposition: 'union' },
        { entity: 'Counter', property: 'scopeKey', disposition: 'sum' },
        { entity: 'Log', property: 'organizationId', disposition: 'kept' },
      ],
    },
    {
      host: 'project',
      references: [
        {
          entity: 'TaskRow',
          property: 'contextId',
          polymorphic: { discriminator: 'contextType', value: 'project' },
          disposition: 're_point',
        },
      ],
    },
  ]);

  afterEach(() => mergeFreezeState.clear());

  it('refuses a @GlobalEntity row created naming an archived Organization, with its survivor', async () => {
    mergeFreezeState.archive('organization', LOSER, MERGE, SURVIVOR);
    const row = Object.assign(new Promotion(), { organizationId: LOSER });
    await expect(guard.beforeCreate(args(row))).rejects.toMatchObject({
      statusCode: 409,
      code: 'ORGANIZATION_MERGED',
      details: { survivorId: SURVIVOR },
    });
    await expect(guard.beforeCreate(args(Object.assign(new Promotion(), { organizationId: OTHER })))).resolves.toBeUndefined();
  });

  it('refuses an id array and a text key holding a frozen Organization', async () => {
    mergeFreezeState.freeze('organization', LOSER, MERGE);
    await expect(
      guard.beforeCreate(args(Object.assign(new Scope(), { allowedOrganizationIds: [OTHER, LOSER] }))),
    ).rejects.toMatchObject({ code: 'RECORD_MERGE_IN_PROGRESS' });
    await expect(
      guard.beforeUpdate(args(Object.assign(new Counter(), { scopeKey: `${OTHER}:${LOSER}` }), { scopeKey: 'x' })),
    ).rejects.toMatchObject({ code: 'RECORD_MERGE_IN_PROGRESS' });
  });

  it('checks an update only for the reference it changes', async () => {
    mergeFreezeState.archive('organization', LOSER, MERGE, SURVIVOR);
    const row = Object.assign(new Promotion(), { organizationId: LOSER });
    await expect(guard.beforeUpdate(args(row, { name: 'renamed' }))).resolves.toBeUndefined();
    await expect(guard.beforeUpdate(args(row, { organizationId: LOSER }))).rejects.toMatchObject({ code: 'ORGANIZATION_MERGED' });
  });

  it('holds a polymorphic reference only when its discriminator names the host, and a Project as an Organization', async () => {
    mergeFreezeState.archive('project', LOSER, MERGE, SURVIVOR);
    await expect(guard.beforeCreate(args(Object.assign(new TaskRow(), { contextId: LOSER })))).rejects.toMatchObject({
      code: 'PROJECT_MERGED',
    });
    await expect(
      guard.beforeCreate(args(Object.assign(new TaskRow(), { contextType: 'order', contextId: LOSER }))),
    ).resolves.toBeUndefined();
  });

  it('leaves a kept reference alone: its rows are history of the archived record', async () => {
    mergeFreezeState.archive('organization', LOSER, MERGE, SURVIVOR);
    await expect(guard.beforeCreate(args(Object.assign(new Log(), { organizationId: LOSER })))).resolves.toBeUndefined();
  });

  /**
   * Issue #2294 (`specs/192-organization-merge/research-2294.md` D2): FR-004's
   * subject is the loser, not the column's new value. An update that moves a
   * declared reference **off** a frozen record is refused too, read from the
   * change set's pre-write snapshot (`changeSet.originalEntity`).
   */
  describe('moving a reference off a frozen record (#2294)', () => {
    const THIRD = '00000000-0000-4000-8000-000000047a05';
    const OTHER_MERGE = '00000000-0000-4000-8000-000000047a06';
    const move = (to: string | null) =>
      args(Object.assign(new Promotion(), { organizationId: to }), { organizationId: to }, { organizationId: LOSER });

    it('refuses a scalar moved to a third record, to the survivor and to null, with the merge id', async () => {
      mergeFreezeState.freeze('organization', LOSER, MERGE);
      for (const to of [THIRD, SURVIVOR, null]) {
        await expect(guard.beforeUpdate(move(to))).rejects.toMatchObject({
          statusCode: 409,
          code: 'RECORD_MERGE_IN_PROGRESS',
          details: { mergeId: MERGE },
        });
      }
    });

    it('lets the merge’s own scope move it, and no other scope', async () => {
      mergeFreezeState.freeze('organization', LOSER, MERGE);
      await expect(withSystemScope(recordMergeScopeReason(MERGE), () => guard.beforeUpdate(move(SURVIVOR)))).resolves.toBeUndefined();
      await expect(
        withSystemScope(recordMergeScopeReason(OTHER_MERGE), () => guard.beforeUpdate(move(SURVIVOR))),
      ).rejects.toMatchObject({ code: 'RECORD_MERGE_IN_PROGRESS' });
      await expect(withSystemScope('integration', () => guard.beforeUpdate(move(SURVIVOR)))).rejects.toMatchObject({
        code: 'RECORD_MERGE_IN_PROGRESS',
      });
    });

    it('lets a row move off an archived record (a hand repair after completion)', async () => {
      mergeFreezeState.archive('organization', LOSER, MERGE, SURVIVOR);
      await expect(guard.beforeUpdate(move(SURVIVOR))).resolves.toBeUndefined();
    });

    it('takes the fast path when nothing is frozen', async () => {
      const lookup = vi.spyOn(mergeFreezeState, 'refusalFor');
      try {
        await expect(guard.beforeUpdate(move(SURVIVOR))).resolves.toBeUndefined();
        // The target side asks about the new value once; the source side asks nothing.
        expect(lookup).toHaveBeenCalledTimes(1);
        expect(lookup).not.toHaveBeenCalledWith('organization', LOSER);
      } finally {
        lookup.mockRestore();
      }
    });

    it('leaves an unchanged reference to the org write guard', async () => {
      mergeFreezeState.freeze('organization', LOSER, MERGE);
      const row = Object.assign(new Promotion(), { organizationId: LOSER, name: 'renamed' });
      await expect(guard.beforeUpdate(args(row, { name: 'renamed' }, { organizationId: LOSER, name: 'p' }))).resolves.toBeUndefined();
    });

    it('refuses an id array that drops the loser, and one that keeps it on the target side', async () => {
      mergeFreezeState.freeze('organization', LOSER, MERGE);
      const dropped = Object.assign(new Scope(), { allowedOrganizationIds: [OTHER] });
      await expect(
        guard.beforeUpdate(args(dropped, { allowedOrganizationIds: [OTHER] }, { allowedOrganizationIds: [OTHER, LOSER] })),
      ).rejects.toMatchObject({ code: 'RECORD_MERGE_IN_PROGRESS' });
      const kept = Object.assign(new Scope(), { allowedOrganizationIds: [LOSER] });
      await expect(
        guard.beforeUpdate(args(kept, { allowedOrganizationIds: [LOSER] }, { allowedOrganizationIds: [OTHER, LOSER] })),
      ).rejects.toMatchObject({ code: 'RECORD_MERGE_IN_PROGRESS' });
    });

    it('refuses a text key that stops naming the loser', async () => {
      mergeFreezeState.freeze('organization', LOSER, MERGE);
      const row = Object.assign(new Counter(), { scopeKey: `${OTHER}:${SURVIVOR}` });
      await expect(
        guard.beforeUpdate(args(row, { scopeKey: row.scopeKey }, { scopeKey: `${OTHER}:${LOSER}` })),
      ).rejects.toMatchObject({ code: 'RECORD_MERGE_IN_PROGRESS' });
    });

    it('reads a polymorphic reference’s original discriminator', async () => {
      mergeFreezeState.freeze('project', LOSER, MERGE);
      const row = Object.assign(new TaskRow(), { contextType: 'order', contextId: THIRD });
      await expect(
        guard.beforeUpdate(
          args(row, { contextType: 'order', contextId: THIRD }, { contextType: 'project', contextId: LOSER }),
        ),
      ).rejects.toMatchObject({ code: 'RECORD_MERGE_IN_PROGRESS' });
      const fromOrder = Object.assign(new TaskRow(), { contextType: 'order', contextId: THIRD });
      await expect(
        guard.beforeUpdate(args(fromOrder, { contextId: THIRD }, { contextType: 'order', contextId: LOSER })),
      ).resolves.toBeUndefined();
    });

    it('lets a kept reference move off the loser', async () => {
      mergeFreezeState.freeze('organization', LOSER, MERGE);
      const row = Object.assign(new Log(), { organizationId: SURVIVOR });
      await expect(guard.beforeUpdate(args(row, { organizationId: SURVIVOR }, { organizationId: LOSER }))).resolves.toBeUndefined();
    });

    it('does not refuse a write with no pre-write snapshot (the recorded blind-write gap)', async () => {
      mergeFreezeState.freeze('organization', LOSER, MERGE);
      const row = Object.assign(new Promotion(), { organizationId: SURVIVOR });
      await expect(guard.beforeUpdate(args(row, { organizationId: SURVIVOR }))).resolves.toBeUndefined();
    });

    it('leaves creates and upserts to the target side', async () => {
      mergeFreezeState.freeze('organization', LOSER, MERGE);
      const row = Object.assign(new Promotion(), { organizationId: SURVIVOR });
      await expect(guard.beforeCreate(args(row))).resolves.toBeUndefined();
      await expect(guard.beforeUpsert(args(row))).resolves.toBeUndefined();
    });
  });

  it('assertMergeWritable refuses what the guard refuses, for a SQL write', () => {
    mergeFreezeState.archive('organization', LOSER, MERGE, SURVIVOR);
    expect(() => assertMergeWritable('organization', [OTHER, null, LOSER])).toThrow(
      expect.objectContaining({ code: 'ORGANIZATION_MERGED' }),
    );
    expect(() => assertMergeWritable('organization', OTHER)).not.toThrow();
    expect(() => assertMergeWritable('organization', null)).not.toThrow();
  });
});
