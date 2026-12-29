import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { describe, expect, it } from 'vitest';
import type { DictionaryService } from './dictionary-service.js';
import { ProjectReadService, type ProjectReadServiceDeps } from './project-read-service.js';
import { createRoleService } from './role-service.js';
import { createProjectTaskContext } from './task-context-descriptor.js';
import type { ProjectAccess } from './project-access.js';

/**
 * Issue #2583 (owner ruling of 2026-12-15) — a Project Role's and a loss
 * reason's name is written in every enabled translation language, not only
 * English and Polish, and read in the reader's language through
 * `pickOperatorText`: the exact tag, then a name of the same primary language,
 * then the row's default name, then English.
 *
 * The write stores every language the body carries — the editor sends the
 * stored map back with its own changes, so a language switched off since is
 * kept (as the return reasons and statuses do, #2713). The SQL of the writes
 * is `backend/test/contract/projects/dictionary-contract.ts`'s.
 */

type StoredRow = {
  id: string;
  code: string;
  name: Record<string, string>;
  defaultName: string;
  isSystem: boolean;
  archivedAt: Date | null;
  position: number;
  updatedAt?: Date;
};

/** A Role service over an in-memory table, its Command Bus running each Command at once. */
function roleService(): { rows: Map<string, StoredRow>; service: DictionaryService } {
  const rows = new Map<string, StoredRow>();
  const em = {
    execute: async (sql: string) => {
      if (sql.includes('max("position")')) return [{ next: 10 }];
      // The dictionary's lock, the name-taken probe and the held codes: nothing in the way.
      return [];
    },
    create: (_entity: unknown, data: Omit<StoredRow, 'isSystem' | 'archivedAt'>) => {
      const row: StoredRow = { isSystem: false, archivedAt: null, ...data };
      rows.set(row.id, row);
      return row;
    },
    flush: async () => undefined,
    findOne: async (_entity: unknown, where: { id: string }) => rows.get(where.id) ?? null,
  } as unknown as EntityManager;
  const commandBus = {
    run: async (command: { run: (ctx: { em: EntityManager }) => Promise<{ result: unknown }> }) =>
      (await command.run({ em })).result,
  } as unknown as CommandBus;
  return { rows, service: createRoleService({ emFactory: () => em, commandBus }) };
}

function readService(rows: Array<Record<string, unknown>>): ProjectReadService {
  const em = { execute: async () => rows } as unknown as EntityManager;
  return new ProjectReadService({ emFactory: () => em } as unknown as ProjectReadServiceDeps);
}

describe('project dictionaries — a name in every enabled language (issue #2583)', () => {
  it('stores a German name and reads it back for a German reader', async () => {
    const { rows, service } = roleService();
    const created = await service.create(
      { defaultName: 'Installer', name: { en: 'Installer', pl: 'Monter', de: 'Monteur' } },
      'de',
    );
    expect(created.name).toEqual({ en: 'Installer', pl: 'Monter', de: 'Monteur' });
    expect(created.label).toBe('Monteur');
    expect(rows.get(created.id)!.name.de).toBe('Monteur');
    expect((await service.get(created.id, 'de-AT')).label).toBe('Monteur');
    expect((await service.get(created.id, 'pl')).label).toBe('Monter');
  });

  it('a rename stores every language the body carries, one switched off since included', async () => {
    const { service } = roleService();
    const created = await service.create({ defaultName: 'Architect', name: { en: 'Architect', fr: 'Architecte' } }, 'en');
    const renamed = await service.update(
      created.id,
      { name: { en: 'Architect', fr: 'Architecte', de: 'Architekt' } },
      'de',
    );
    expect(renamed.name).toEqual({ en: 'Architect', fr: 'Architecte', de: 'Architekt' });
    expect(renamed.label).toBe('Architekt');
  });

  it('a reader whose language has no name reads the default name before the English one', async () => {
    const { service } = roleService();
    const created = await service.create({ defaultName: 'Installer', name: { en: 'Fitter', pl: 'Monter' } }, 'it');
    expect(created.label).toBe('Installer');
  });

  it('the Role and loss-reason lists name each row the same way', async () => {
    const read = readService([
      {
        id: '00000000-0000-4000-8000-0000000025a1',
        code: 'installer',
        name: { en: 'Fitter', de: 'Monteur' },
        default_name: 'Installer',
        is_system: false,
        archived_at: null,
        position: 10,
      },
    ]);
    expect((await read.roles(true, 'de'))[0]!.label).toBe('Monteur');
    expect((await read.lossReasons(true, 'de-CH'))[0]!.label).toBe('Monteur');
    expect((await read.roles(true, 'it'))[0]!.label).toBe('Installer');
  });

  it('a stage task’s note names its responsible Role in the reader’s language', async () => {
    const ROLE_ID = '00000000-0000-4000-8000-0000000025a2';
    const em = {
      execute: async () => [{ name: { en: 'Fitter', de: 'Monteur' }, default_name: 'Installer' }],
    } as unknown as EntityManager;
    const context = createProjectTaskContext({
      access: {} as unknown as ProjectAccess,
      emFactory: () => em,
      translate: async (_key, _language, params) => String(params?.role),
    });
    expect(await context.renderNote!(`role:${ROLE_ID}`, 'de')).toBe('Monteur');
    expect(await context.renderNote!(`role:${ROLE_ID}`, 'it')).toBe('Installer');
  });
});
