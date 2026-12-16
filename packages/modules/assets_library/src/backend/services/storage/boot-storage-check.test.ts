// Issue #2619 — the boot-time check of the local assets directory. It warns
// and never refuses: a boot hook that throws stops the process.

import { describe, expect, it, vi } from 'vitest';

import { runBootStorageCheck, type BootCheckedAdapter } from './boot-storage-check.js';

function logStub() {
  return { error: vi.fn<(obj: object, msg: string) => void>() };
}

const ids = () => ({ uid: 1000, gid: 1000 });

describe('runBootStorageCheck', () => {
  it('does not check an adapter that is not local', async () => {
    const selfCheck = vi.fn(async () => ({ ok: false, reason: 'nope' }));
    const adapter: BootCheckedAdapter = { code: 's3', selfCheck };
    const log = logStub();
    await runBootStorageCheck({ getActive: async () => adapter, log, processIds: ids });
    expect(selfCheck).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  it('writes nothing when the local directory passes', async () => {
    const adapter: BootCheckedAdapter = {
      code: 'local',
      baseDir: '/app/backend/var/assets',
      selfCheck: async () => ({ ok: true }),
    };
    const log = logStub();
    await runBootStorageCheck({ getActive: async () => adapter, log, processIds: ids });
    expect(log.error).not.toHaveBeenCalled();
  });

  it('writes exactly one error naming the path, the process ids and the fix', async () => {
    const adapter: BootCheckedAdapter = {
      code: 'local',
      baseDir: '/app/backend/var/assets',
      selfCheck: async () => ({
        ok: false,
        reason: "EACCES: permission denied, mkdir '/app/backend/var/assets'",
      }),
    };
    const log = logStub();
    await runBootStorageCheck({ getActive: async () => adapter, log, processIds: ids });
    expect(log.error).toHaveBeenCalledTimes(1);
    const [context, message] = log.error.mock.calls[0]!;
    expect(context).toMatchObject({
      baseDir: '/app/backend/var/assets',
      uid: 1000,
      gid: 1000,
      reason: expect.stringContaining('EACCES'),
    });
    expect(message).toContain('/app/backend/var/assets');
    expect(message).toContain('uid 1000');
    // The running container, not `compose run` (which needs the project and
    // the image tag to reach the real volume).
    expect(message).toContain('docker exec -u root <backend container> chown -R node:node /app/backend/var');
    expect(message).toContain('ps backend');
    expect(message).not.toContain('compose.prod.yml run');
    expect(message).toContain('assets.local.base_dir');
    expect(message).toContain('0.115.0');
  });

  it('logs, and does not throw, when the active adapter cannot be resolved', async () => {
    const log = logStub();
    await expect(
      runBootStorageCheck({
        getActive: async () => {
          throw new Error('settings unavailable');
        },
        log,
        processIds: ids,
      }),
    ).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(log.error.mock.calls[0]![0]).toMatchObject({
      reason: expect.stringContaining('settings unavailable'),
    });
  });

  it('logs, and does not throw, when the check itself throws', async () => {
    const adapter: BootCheckedAdapter = {
      code: 'local',
      baseDir: '/srv/assets',
      selfCheck: async () => {
        throw new Error('boom');
      },
    };
    const log = logStub();
    await expect(
      runBootStorageCheck({ getActive: async () => adapter, log, processIds: ids }),
    ).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledTimes(1);
  });
});
