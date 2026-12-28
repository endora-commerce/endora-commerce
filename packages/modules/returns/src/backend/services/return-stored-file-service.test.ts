import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { ReturnStoredFileService } from './return-stored-file-service.js';

/** Issue #2700 — `returnStoredFilePort`: the files whose attachment rows a demo reset deleted. */
function service(named: readonly string[], remove: (locator: string) => Promise<void> = async () => undefined) {
  const deleted: string[] = [];
  const em = { find: async () => named.map((storageLocator) => ({ storageLocator })) } as unknown as EntityManager;
  const storage = {
    getForBackend: async (backend: string) => ({
      delete: async ({ locator }: { locator: string }) => {
        await remove(locator);
        deleted.push(`${backend} ${locator}`);
      },
    }),
  };
  return { files: new ReturnStoredFileService(() => em, storage as never), deleted };
}
const file = (locator: string, backend = 'local') => ({ backend, locator });

describe('ReturnStoredFileService', () => {
  it('removes each file from the backend that holds it', async () => {
    const { files, deleted } = service([]);
    expect(await files.removeStoredFiles([file('returns/org/a'), file('returns/guest/b', 's3')])).toEqual({ removed: 2, kept: [] });
    expect(deleted).toEqual(['local returns/org/a', 's3 returns/guest/b']);
  });

  it('keeps a file an attachment still names, and one that is not this module\'s', async () => {
    const { files, deleted } = service(['returns/org/used']);
    const result = await files.removeStoredFiles([file('returns/org/used'), file('assets/logo.png'), file('returns/org/a')]);
    expect(result.removed).toBe(1);
    expect(result.kept.map((kept) => kept.locator)).toEqual(['returns/org/used', 'assets/logo.png']);
    expect(deleted).toEqual(['local returns/org/a']);
  });

  it('counts a file that is gone already, and goes on after one it cannot remove', async () => {
    const { files, deleted } = service([], async (locator) => {
      if (locator.endsWith('gone')) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      if (locator.endsWith('locked')) throw new Error('access denied');
    });
    const result = await files.removeStoredFiles([file('returns/o/gone'), file('returns/o/locked'), file('returns/o/a')]);
    expect(result).toEqual({ removed: 2, kept: [{ ...file('returns/o/locked'), reason: 'access denied' }] });
    expect(deleted).toEqual(['local returns/o/a']);
  });

  it('lets a switched-off media library through as itself', async () => {
    const { files } = service([], async () => {
      throw new ModuleDisabledError('assets_library');
    });
    await expect(files.removeStoredFiles([file('returns/o/a')])).rejects.toBeInstanceOf(ModuleDisabledError);
  });
});
