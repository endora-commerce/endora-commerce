import { describe, expect, it, vi } from 'vitest';
import { StoredObjectErasure } from './stored-object-erasure.js';

/** Issue #3915 — an erasure pass deletes a file of its own module, and nothing else in the store. */
const build = (moduleId: string | undefined, failure?: Error) => {
  const remove = vi.fn(async () => {
    if (failure) throw failure;
  });
  const getForBackend = vi.fn(async () => ({ delete: remove }));
  const caller = () => (moduleId === undefined ? undefined : { moduleId, customerAccountId: 'a' });
  return { port: new StoredObjectErasure({ getForBackend } as never, caller), remove, getForBackend };
};

describe('storedObjectErasurePort', () => {
  it('deletes a file stored under the calling module, from the store that holds it', async () => {
    const { port, remove, getForBackend } = build('returns');
    await port.deleteOwn({ backend: 's3', locator: 'returns/org/file' });
    expect(getForBackend).toHaveBeenCalledWith('s3');
    expect(remove).toHaveBeenCalledWith({ locator: 'returns/org/file' });
  });

  it.each(['assets/2026/logo.png', 'returns', 'returns/', 'returns/../assets/logo.png', 'returns//x', 'returns_other/x', '/returns/x', 'returns/..\\x'])(
    'refuses %s',
    async (locator) => {
      const { port, getForBackend } = build('returns');
      await expect(port.deleteOwn({ backend: 'local', locator })).rejects.toThrow(/not its own/);
      expect(getForBackend).not.toHaveBeenCalled();
    },
  );

  it('refuses a call that no pass made', async () => {
    await expect(build(undefined).port.deleteOwn({ backend: 'local', locator: 'returns/x' })).rejects.toThrow(/only within an erasure pass/);
  });

  it('counts a file that is gone already as deleted, and no other failure', async () => {
    const gone = Object.assign(new Error('no such file'), { code: 'ENOENT' });
    await expect(build('returns', gone).port.deleteOwn({ backend: 'local', locator: 'returns/x' })).resolves.toBeUndefined();
    await expect(build('returns', new Error('timeout')).port.deleteOwn({ backend: 'local', locator: 'returns/x' })).rejects.toThrow('timeout');
  });
});
