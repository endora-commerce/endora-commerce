/**
 * Issue #2474 — an asset or folder write is a Command (Constitution XIII).
 *
 * The writes the media library makes on its own tables — an upload, an
 * asset's edit, soft delete, restore, move and move of many, and a folder's
 * create, edit and delete — run through the **real** `CommandBus` here, with a
 * recording audit port and an in-memory EntityManager. The bus writes the one
 * entry, naming the operator, in the write's own transaction; the services
 * write none by hand.
 *
 * `Asset` and `AssetFolder` are `@GlobalEntity` and are about no tenant-scoped
 * record, so an entry may carry values (`specs/conventions/audit-state.md`
 * §5). The action names, the objects and the recorded state are the ones
 * written by hand before.
 *
 * The file is stored before the upload's Command opens its transaction, and
 * removed again when that transaction fails: the bytes never sit inside it.
 */
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { Asset } from '../entities/asset.entity.js';
import { AssetFolder } from '../entities/asset-folder.entity.js';
import { AssetsLibraryService } from './assets-library.service.js';
import { FoldersService } from './folders.service.js';
import { AssetReferenceRegistry } from './reference-registry.js';

const ADMIN_USER = randomUUID();
const FOLDER_A = 'f0000000-0000-4000-8000-00000000000a';
const FOLDER_B = 'f0000000-0000-4000-8000-00000000000b';
const ASSET_1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const ASSET_2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const HIDDEN = 'aaaaaaaa-0000-4000-8000-000000000003';

// A one-pixel PNG: enough for the sniff to answer `image/png`.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    const actual = row[key] ?? null;
    if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
      if ('$in' in value) return (value as { $in: unknown[] }).$in.includes(actual);
      if ('$ne' in value) return actual !== (value as { $ne: unknown }).$ne;
    }
    return actual === (value ?? null);
  });
}

/**
 * Two views of the two tables: the Command's transactional `em` (what the bus
 * forks) and the service's own `emFactory()`. Every write made through the
 * second is counted, so a write outside the Command's transaction shows.
 */
function memoryEms(stored: { assets?: Row[]; folders?: Row[] }, opts: { failCommit?: boolean } = {}) {
  const tables = new Map<unknown, Row[]>([
    [Asset, [...(stored.assets ?? [])]],
    [AssetFolder, [...(stored.folders ?? [])]],
  ]);
  const writesOutside: string[] = [];
  const pending: Row[] = [];
  const removed: Row[] = [];
  const table = (entity: unknown): Row[] => tables.get(entity) ?? [];
  const reads = {
    findOne: async (entity: unknown, where: Row): Promise<Row | null> =>
      table(entity).find((row) => matches(row, where)) ?? null,
    findOneOrFail: async (entity: unknown, where: Row): Promise<Row> => {
      const row = table(entity).find((r) => matches(r, where));
      if (!row) throw new Error('not found');
      return row;
    },
    find: async (entity: unknown, where: Row) => table(entity).filter((row) => matches(row, where)),
    count: async (entity: unknown, where: Row) => table(entity).filter((row) => matches(row, where)).length,
    execute: async () => [],
  };
  const write = {
    create: (entity: new () => object, data: Row) => Object.assign(new entity(), data) as Row,
    persist(row: Row) {
      pending.push(row);
      return this;
    },
    remove(row: Row | Row[]) {
      for (const r of Array.isArray(row) ? row : [row]) removed.push(r);
      return this;
    },
    flush: async () => {
      if (opts.failCommit) throw new Error('commit failed');
      for (const row of pending.splice(0)) {
        const rows = table(row.constructor);
        if (!rows.includes(row)) rows.push(row);
      }
      for (const row of removed.splice(0)) {
        const rows = table(row.constructor);
        const at = rows.indexOf(row);
        if (at >= 0) rows.splice(at, 1);
      }
    },
  };
  const tx = {
    ...reads,
    ...write,
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => fn(tx),
  };
  const outside = {
    ...reads,
    create: (entity: new () => object, data: Row) => {
      writesOutside.push('create');
      return write.create(entity, data);
    },
    persist(row: Row) {
      writesOutside.push('persist');
      write.persist.call(this, row);
      return this;
    },
    remove(row: Row) {
      writesOutside.push('remove');
      write.remove.call(this, row);
      return this;
    },
    flush: async () => {
      writesOutside.push('flush');
      await write.flush();
    },
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => {
      writesOutside.push('transactional');
      return fn(outside);
    },
  };
  return { assetRows: table(Asset), folderRows: table(AssetFolder), tx, outside, writesOutside };
}

function storedAsset(id: string, extra: Row = {}): Row {
  return Object.assign(new Asset(), {
    id,
    kind: 'image',
    filename: `${id.slice(-4)}.png`,
    label: null,
    mimeType: 'image/png',
    sizeBytes: '68',
    visibility: 'public',
    storageBackend: 'local',
    storageLocator: `aa/${id}.png`,
    storageUrl: `/assets/file/${id}`,
    folderId: null,
    deletedAt: null,
    purgeAfterAt: null,
    pendingCleanup: false,
    ...extra,
  }) as unknown as Row;
}

function storedFolder(id: string, name: string, parentId: string | null = null): Row {
  return Object.assign(new AssetFolder(), { id, name, parentId, position: 0 }) as unknown as Row;
}

function harness(
  stored: Parameters<typeof memoryEms>[0] = {},
  opts: { failCommit?: boolean; hidden?: readonly string[] } = {},
) {
  const ems = memoryEms(stored, opts);
  const entries: RecordAuditInput[] = [];
  const handWritten: RecordAuditInput[] = [];
  const auditPort = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async (input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return {} as never;
    },
  };
  // A writer that still records by hand reaches this port, not the bus's, so
  // its rows are counted in `handWritten` rather than as the Command's entry.
  const handPort = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return input as never;
    },
    record: auditPort.record,
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const bus = new CommandBus({ em: ems.tx } as never, auditPort as never, events as never);
  const run = bus.run.bind(bus);

  const storage: string[] = [];
  const adapter = {
    code: 'local' as const,
    newLocator: ({ assetId }: { assetId: string }) => `aa/${assetId}.png`,
    async put({ locator, stream }: { locator: string; stream: AsyncIterable<unknown> }) {
      for await (const _chunk of stream) {
        /* drain */
      }
      storage.push(`put ${locator}`);
    },
    async delete({ locator }: { locator: string }) {
      storage.push(`delete ${locator}`);
    },
    resolveUrl: async ({ locator }: { locator: string }) => ({ url: `https://files.test/${locator}`, expiresAt: null }),
  };
  const adapters = {
    getActive: async () => adapter,
    getForBackend: async () => adapter,
    localPublicBase: async () => 'https://files.test',
  };
  const hidden = new Set(opts.hidden ?? []);
  const visibility = {
    exclusionFor: async () => [...hidden],
    hiddenAmong: async (ids: readonly string[]) => new Set(ids.filter((id) => hidden.has(id))),
    visibleReferences: async () => [],
  };
  const referenceRegistry = new AssetReferenceRegistry();
  const em = () => ems.outside as unknown as EntityManager;
  const announced: string[][] = [];

  // Each dependency answers both the shape it has now and the shape it had
  // before the Commands, so a service still built the old way fails on what it
  // records rather than on a missing member.
  const assets = new AssetsLibraryService({
    emFactory: em,
    adapters: adapters as never,
    referenceRegistry,
    visibility,
    loadUploadPolicy: async () => ({ allowedTypes: ['*'], maxFileSizeMb: 0 }),
    loadRetentionDays: async () => 30,
    auditLog: handPort,
    commandBus: { run },
    announceAssetsChanged: async (ids: readonly string[]) => {
      announced.push([...ids]);
    },
  } as never);
  const folders = new FoldersService(
    em,
    referenceRegistry,
    visibility,
    Object.assign({ run }, handPort) as never,
    async () => 30,
  );
  return { assets, folders, referenceRegistry, entries, handWritten, storage, announced, ...ems };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'assets library command test', fn);
}

function upload(h: ReturnType<typeof harness>) {
  return h.assets.upload({
    filename: 'photo.png',
    declaredMime: 'image/png',
    stream: Readable.from([TINY_PNG]),
    declaredSize: 0,
    folderId: null,
    label: null,
    visibility: 'private',
  });
}

describe('an asset write is a Command (#2474)', () => {
  it('an upload records one `asset.upload` entry naming the operator, the file stored before the transaction', async () => {
    const h = harness();

    const detail = await asAdmin(() => upload(h));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'asset.upload',
      objectType: 'asset',
      objectId: detail.id,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { filename: 'photo.png', kind: 'image', visibility: 'private' },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.assetRows.map((r) => r['id'])).toEqual([detail.id]);
    expect(h.storage).toEqual([`put aa/${detail.id}.png`]);
  });

  it('an upload whose transaction fails removes the stored file and records nothing', async () => {
    const h = harness({}, { failCommit: true });

    await expect(asAdmin(() => upload(h))).rejects.toThrow('commit failed');

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.assetRows).toEqual([]);
    expect(h.storage).toHaveLength(2);
    expect(h.storage[1]).toBe(h.storage[0]!.replace('put', 'delete'));
  });

  it('an edit records one `asset.update` entry with the file name and the visibility', async () => {
    const h = harness({ assets: [storedAsset(ASSET_1, { filename: 'old.png' })] });

    await asAdmin(() => h.assets.patchAsset(ASSET_1, { filename: 'new.png', label: 'Label' }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'asset.update',
      objectType: 'asset',
      objectId: ASSET_1,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { filename: 'new.png', visibility: 'public' },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.assetRows[0]).toMatchObject({ filename: 'new.png', label: 'Label' });
    expect(h.announced).toEqual([[ASSET_1]]);
  });

  it('a visibility change records one `asset.update` entry on the transaction', async () => {
    const h = harness({ assets: [storedAsset(ASSET_1)] });

    await asAdmin(() => h.assets.setVisibility(ASSET_1, 'private'));

    expect(h.handWritten).toEqual([]);
    expect(h.entries.map((e) => [e.action, e.stateAfter])).toEqual([
      ['asset.update', { filename: storedAsset(ASSET_1)['filename'], visibility: 'private' }],
    ]);
    expect(h.writesOutside).toEqual([]);
  });

  it('an edit of an asset that does not exist writes and records nothing', async () => {
    const h = harness();

    await expect(asAdmin(() => h.assets.patchAsset(ASSET_1, { label: 'x' }))).rejects.toMatchObject({
      statusCode: 404,
    });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('a soft delete records one `asset.soft_delete` entry with the file name it had', async () => {
    const h = harness({ assets: [storedAsset(ASSET_1, { filename: 'gone.png' })] });

    await asAdmin(() => h.assets.softDelete(ASSET_1));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'asset.soft_delete',
      objectType: 'asset',
      objectId: ASSET_1,
      actorAdminUserId: ADMIN_USER,
      stateBefore: { filename: 'gone.png' },
      stateAfter: null,
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.assetRows[0]?.['deletedAt']).toBeInstanceOf(Date);
    expect(h.announced).toEqual([[ASSET_1]]);
  });

  it('a soft delete of an asset already deleted writes and records nothing', async () => {
    const deletedAt = new Date('2026-12-01T00:00:00Z');
    const h = harness({ assets: [storedAsset(ASSET_1, { deletedAt })] });

    const out = await asAdmin(() => h.assets.softDelete(ASSET_1));

    expect(out.deletedAt).toEqual(deletedAt);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
  });

  it('a soft delete refused over a reference writes and records nothing', async () => {
    const h = harness({ assets: [storedAsset(ASSET_1)] });
    h.referenceRegistry.register({
      ownerModuleId: 'cms',
      findReferences: async () => [{ assetId: ASSET_1, kind: 'cms.page', entityId: 'p-1', label: 'Home' }],
    } as never);

    await expect(asAdmin(() => h.assets.softDelete(ASSET_1))).rejects.toMatchObject({ statusCode: 409 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.assetRows[0]?.['deletedAt'] ?? null).toBeNull();
  });

  it('a restore records one `asset.restore` entry with the file name', async () => {
    const h = harness({
      assets: [storedAsset(ASSET_1, { filename: 'back.png', deletedAt: new Date(), pendingCleanup: true })],
    });

    await asAdmin(() => h.assets.restore(ASSET_1));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'asset.restore',
      objectType: 'asset',
      objectId: ASSET_1,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { filename: 'back.png' },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.assetRows[0]).toMatchObject({ deletedAt: null, purgeAfterAt: null, pendingCleanup: false });
  });

  it('a move records one `asset.move` entry with the target folder', async () => {
    const h = harness({ assets: [storedAsset(ASSET_1)], folders: [storedFolder(FOLDER_A, 'A')] });

    await asAdmin(() => h.assets.move(ASSET_1, FOLDER_A));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'asset.move',
      objectType: 'asset',
      objectId: ASSET_1,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { folderId: FOLDER_A },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.assetRows[0]?.['folderId']).toBe(FOLDER_A);
  });

  it('a move of many records one `asset.move_many` entry for the batch, naming the assets moved', async () => {
    const h = harness(
      { assets: [storedAsset(ASSET_1), storedAsset(ASSET_2), storedAsset(HIDDEN)] },
      { hidden: [HIDDEN] },
    );

    const out = await asAdmin(() => h.assets.moveMany([ASSET_1, ASSET_2, HIDDEN], FOLDER_A));

    expect(out).toEqual({ movedCount: 2 });
    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'asset.move_many',
      objectType: 'asset',
      objectId: FOLDER_A,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { folderId: FOLDER_A, assetIds: [ASSET_1, ASSET_2] },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.assetRows.map((r) => r['folderId'] ?? null)).toEqual([FOLDER_A, FOLDER_A, null]);
  });

  it('a move of many to the root that moves nothing writes and records nothing', async () => {
    const h = harness({ assets: [storedAsset(HIDDEN)] }, { hidden: [HIDDEN] });

    const out = await asAdmin(() => h.assets.moveMany([HIDDEN], null));

    expect(out).toEqual({ movedCount: 0 });
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
  });
});

describe('a folder write is a Command (#2474)', () => {
  it('a create records one `asset_folder.create` entry with the name and the parent', async () => {
    const h = harness({ folders: [storedFolder(FOLDER_A, 'A')] });

    const created = await asAdmin(() => h.folders.createFolder({ parentId: FOLDER_A, name: 'Contracts' }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'asset_folder.create',
      objectType: 'asset_folder',
      objectId: created.id,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { name: 'Contracts', parentId: FOLDER_A },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.folderRows.map((r) => r['id'])).toEqual([FOLDER_A, created.id]);
  });

  it('a create under a parent that does not exist writes and records nothing', async () => {
    const h = harness();

    await expect(
      asAdmin(() => h.folders.createFolder({ parentId: FOLDER_A, name: 'Orphan' })),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.folderRows).toEqual([]);
  });

  it('an edit records one `asset_folder.update` entry with the name and the parent', async () => {
    const h = harness({ folders: [storedFolder(FOLDER_A, 'A'), storedFolder(FOLDER_B, 'B')] });

    await asAdmin(() => h.folders.patchFolder(FOLDER_B, { name: 'B2', parentId: FOLDER_A }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'asset_folder.update',
      objectType: 'asset_folder',
      objectId: FOLDER_B,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { name: 'B2', parentId: FOLDER_A },
    });
    expect(h.writesOutside).toEqual([]);
  });

  it('an edit that would make a cycle writes and records nothing', async () => {
    const h = harness({ folders: [storedFolder(FOLDER_A, 'A'), storedFolder(FOLDER_B, 'B', FOLDER_A)] });

    await expect(
      asAdmin(() => h.folders.patchFolder(FOLDER_A, { parentId: FOLDER_B })),
    ).rejects.toMatchObject({ statusCode: 422 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it.each(['cancel', 'moveContentsToParent', 'deleteRecursively'] as const)(
    'a delete (%s) records one `asset_folder.delete` entry, naming the assets re-homed',
    async (strategy) => {
      const h = harness(
        {
          folders: [storedFolder(FOLDER_A, 'A'), storedFolder(FOLDER_B, 'Contracts', FOLDER_A)],
          assets: [storedAsset(HIDDEN, { folderId: FOLDER_B })],
        },
        { hidden: [HIDDEN] },
      );

      await asAdmin(() => h.folders.deleteFolder(FOLDER_B, strategy));

      expect(h.handWritten).toEqual([]);
      expect(h.entries).toHaveLength(1);
      expect(h.entries[0]).toMatchObject({
        action: 'asset_folder.delete',
        objectType: 'asset_folder',
        objectId: FOLDER_B,
        actorAdminUserId: ADMIN_USER,
        stateBefore: { name: 'Contracts', strategy, rehomedAssetIds: [HIDDEN] },
        stateAfter: null,
      });
      expect(h.writesOutside).toEqual([]);
      expect(h.folderRows.map((r) => r['id'])).toEqual([FOLDER_A]);
      expect(h.assetRows[0]?.['folderId']).toBe(FOLDER_A);
    },
  );

  it('a delete refused because the folder is not empty writes and records nothing', async () => {
    const h = harness({
      folders: [storedFolder(FOLDER_B, 'Contracts')],
      assets: [storedAsset(ASSET_1, { folderId: FOLDER_B })],
    });

    await expect(asAdmin(() => h.folders.deleteFolder(FOLDER_B, 'cancel'))).rejects.toMatchObject({
      statusCode: 409,
    });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.folderRows).toHaveLength(1);
  });
});
