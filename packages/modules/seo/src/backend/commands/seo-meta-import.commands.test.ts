import { describe, expect, it, vi } from 'vitest';
import { UniqueConstraintViolationException, type EntityManager } from '@mikro-orm/postgresql';
import { SEO_META_CHANGED_EVENT, SEO_PAGE_DIRECTIVES_CHANGED_EVENT, seoMetaChangedEventSchema, seoPageDirectivesChangedEventSchema } from '@endora-commerce/contracts';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { SeoMetaImport } from '../entities/seo-meta-import.entity.js';
import { SeoMetaImportItem } from '../entities/seo-meta-import-item.entity.js';
import { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import {
  makeImportSeoMetaOverridesCommand,
  makeRevertSeoMetaImportCommand,
  seoMetaPagesAnnouncer,
  seoPageDirectivesAnnouncer,
  type ImportSeoMetaOverridesInput,
  type SeoMetaRowChange,
  type SeoMetaSheetWrite,
} from './seo-meta-import.commands.js';

/**
 * Spec 216 (`contracts/ports.md` §7, FR-066) — what the two Commands hand to the announcers, over an
 * in-memory entity manager. What they write is in
 * `backend/test/integration/seo/seo-meta-import-command.test.ts` and `seo-meta-import-revert.test.ts`.
 */

const uuid = (n: number) => `21600000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [PAGE, OTHER, IMPORT] = [uuid(1), uuid(2), uuid(3)];

/** Rows by entity, enough of the entity manager for these Commands; `log` holds the order of events. */
function memory(options: { flushError?: Error } = {}) {
  const rows = new Map<unknown, Set<object>>();
  const log: string[] = [];
  const of = (entity: unknown) => rows.get(entity) ?? rows.set(entity, new Set()).get(entity)!;
  const em = {
    execute: async (sql: string) => {
      if (sql.includes('clock_timestamp')) return [{ now: new Date() }];
      log.push(sql.includes('advisory') ? 'lock' : 'purge');
      return [];
    },
    find: async (entity: unknown, where: Record<string, unknown>) =>
      [...of(entity)].filter((row) => {
        const r = row as Record<string, unknown>;
        if (entity === SeoMetaImportItem) return (r['ordinal'] as number) >= (where['ordinal'] as { $gte: number }).$gte;
        return r['entityType'] === where['entityType'] && (where['entityId'] as { $in: string[] }).$in.includes(r['entityId'] as string);
      }),
    findOne: async (entity: unknown) => [...of(entity)][0] ?? null,
    create: (entity: new () => object, data: object) => Object.assign(new entity(), data),
    persist: (row: object) => void of(row.constructor).add(row),
    remove: (row: object) => void of(row.constructor).delete(row),
    nativeUpdate: async (entity: unknown, _where: unknown, data: object) => void [...of(entity)].forEach((row) => Object.assign(row, data)),
    flush: async () => {
      if (options.flushError !== undefined) throw options.flushError;
      log.push('flush');
    },
    clear: () => undefined,
  };
  const run = <T>(command: Command<T>) =>
    command.run({ em: em as unknown as EntityManager, actor: { actorAdminUserId: null } } as unknown as CommandContext);
  return { run, log, of };
}

const override = (entityId: string, values: Partial<SeoMetaOverride>) =>
  Object.assign(new SeoMetaOverride(), { entityType: 'category', entityId, locale: 'pl-PL', ...values });
const write = (entityId: string, values: Record<string, string | null>): SeoMetaSheetWrite => ({ entityType: 'category', entityId, locale: 'pl-PL', values });
const importOf = (writes: readonly SeoMetaSheetWrite[], announcers: ImportSeoMetaOverridesInput['announcers']) =>
  makeImportSeoMetaOverridesCommand({ importId: IMPORT, fileName: null, writes, refused: 0, announcers });

describe('what an import and its undo hand to the announcers', () => {
  it('every changed override once, after the writes, naming exactly the values that changed', async () => {
    const world = memory();
    const seen: Array<readonly SeoMetaRowChange[]> = [];
    const announcers = [0, 1].map(() => async (changes: readonly SeoMetaRowChange[]) => {
      world.log.push('announce');
      seen.push(changes);
    });
    world.of(SeoMetaOverride).add(override(PAGE, { title: 'Old', ogImageUrl: '/a.png' }));
    await world.run(importOf([write(PAGE, { title: 'New' }), write(OTHER, { title: 'T', description: 'D' })], announcers));

    expect(world.log[0]).toBe('lock');
    expect(world.log.slice(-3)).toEqual(['purge', 'announce', 'announce']);
    expect(seen[0]).toBe(seen[1]);
    expect(seen[0]!.map((change) => [change.address.entityId, change.changedKeys])).toEqual([
      [PAGE, ['title']],
      [OTHER, ['description', 'title']],
    ]);
    expect(seen[0]![0]).toMatchObject({ before: { title: 'Old', ogImageUrl: '/a.png' }, after: { title: 'New', ogImageUrl: '/a.png' } });
    expect(seen[0]![1]!.before).toBeNull();

    const undone: Array<readonly SeoMetaRowChange[]> = [];
    // The second page of items is asked for; the in-memory rows end there.
    await world.run(makeRevertSeoMetaImportCommand({ importId: IMPORT, announcers: [async (changes) => void undone.push(changes)] }));
    expect(undone).toHaveLength(1);
    expect(undone[0]!.map((change) => [change.address.entityId, change.changedKeys, change.after === null])).toEqual([
      [PAGE, ['title'], false],
      [OTHER, ['description', 'title'], true],
    ]);
  });

  it('nothing when nothing changed', async () => {
    const world = memory();
    const announcer = vi.fn(async () => undefined);
    world.of(SeoMetaOverride).add(override(PAGE, { title: 'Same' }));
    const outcome = await world.run(importOf([write(PAGE, { title: 'Same' })], [announcer]));
    expect(outcome).toMatchObject({ skipAudit: true, result: { importId: null, outcomes: { unchanged: 1 } } });
    expect(world.of(SeoMetaImport).size).toBe(0);

    // An undo that finds every override in its state before the import restores without a write.
    await world.run(importOf([write(PAGE, { title: 'New' })], []));
    for (const row of world.of(SeoMetaOverride)) Object.assign(row, { title: 'Same' });
    expect(await world.run(makeRevertSeoMetaImportCommand({ importId: IMPORT, announcers: [announcer] }))).toMatchObject({ result: { reverted: 1, undoStatus: 'reverted' } });
    expect(announcer).not.toHaveBeenCalled();
  });

  it('answers 409 when an override was created at the same address meanwhile', async () => {
    const world = memory({ flushError: new UniqueConstraintViolationException(new Error('duplicate key')) });
    await expect(world.run(importOf([write(PAGE, { title: 'New' })], []))).rejects.toMatchObject({ statusCode: 409, code: 'VERSION_CONFLICT' });
  });

  it('answers 409 when an override whose language differs only in case was created meanwhile', async () => {
    const world = memory();
    world.of(SeoMetaOverride).add(override(PAGE, { title: 'Theirs', locale: 'pl-pl' }));
    await expect(world.run(importOf([write(PAGE, { title: 'New' })], []))).rejects.toMatchObject({ statusCode: 409, code: 'VERSION_CONFLICT' });
  });

  it('the pages announcer names each page once, whatever number of its languages changed', async () => {
    const emit = vi.fn();
    const change = (entityId: string, locale: string): SeoMetaRowChange => ({
      overrideId: uuid(9), address: { entityType: 'category', entityId, channelId: null, locale }, before: null, after: { title: 'T' }, changedKeys: ['title'],
    });
    await seoMetaPagesAnnouncer(emit)([change(PAGE, 'pl-PL'), change(PAGE, 'en-US'), change(OTHER, 'pl-PL')], {} as EntityManager);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0]![0]).toBe(SEO_META_CHANGED_EVENT);
    expect(seoMetaChangedEventSchema.parse(emit.mock.calls[0]![1]).targets).toEqual([
      { entityType: 'category', entityId: PAGE },
      { entityType: 'category', entityId: OTHER },
    ]);
  });

  it('the directives announcer names the pages whose directive or canonical changed, and the pages naming them', async () => {
    const emit = vi.fn();
    const NAMER = uuid(4);
    const find = vi.fn(async () => [{ entityType: 'cms_page', entityId: NAMER }]);
    const change = (entityId: string, changedKeys: string[]): SeoMetaRowChange => ({
      overrideId: uuid(9), address: { entityType: 'category', entityId, channelId: null, locale: 'pl-PL' }, before: null, after: null, changedKeys,
    });
    const announce = (changes: SeoMetaRowChange[]) => seoPageDirectivesAnnouncer(emit)(changes, { find } as unknown as EntityManager);

    await announce([change(PAGE, ['title'])]);
    expect(find).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();

    await announce([change(PAGE, ['robots', 'title']), change(OTHER, ['canonical']), change(uuid(5), ['title'])]);
    expect(find).toHaveBeenCalledTimes(1);
    expect(find.mock.calls[0]).toMatchObject([SeoMetaOverride, { canonicalKind: 'entity', canonicalEntityType: 'category', canonicalEntityId: { $in: [PAGE, OTHER] } }, {}]);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0]![0]).toBe(SEO_PAGE_DIRECTIVES_CHANGED_EVENT);
    expect(seoPageDirectivesChangedEventSchema.parse(emit.mock.calls[0]![1])).toMatchObject({
      salesChannelIds: null,
      targets: [{ entityType: 'category', entityId: PAGE }, { entityType: 'category', entityId: OTHER }, { entityType: 'cms_page', entityId: NAMER }],
    });
  });
});
