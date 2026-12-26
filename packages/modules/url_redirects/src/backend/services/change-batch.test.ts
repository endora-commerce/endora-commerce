import { describe, expect, it } from 'vitest';
import { ChangeBatch, type ChangeBatchTargets } from './change-batch.js';

/** Issue #3196 — the events of one commit ask for the compile and the reconcile once. */
function recorder(): { log: string[]; targets: ChangeBatchTargets } {
  const log: string[] = [];
  return {
    log,
    targets: {
      schedule: async (ids) => void log.push(`compile ${ids === null ? 'every' : ids.join(',')}`),
      reconcile: async (type, ids) => void log.push(`reconcile ${type} ${ids.join(',')}`),
    },
  };
}

describe('ChangeBatch', () => {
  it('asks once for everything collected, each id once, and then for nothing', async () => {
    const { log, targets } = recorder();
    const batch = new ChangeBatch();
    for (let i = 0; i < 3; i += 1) {
      batch.compile(['a']);
      batch.reconcile('category', ['*']);
    }
    batch.compile(['b']);
    batch.reconcile('page', ['p1']);
    await batch.flush(targets);
    await batch.flush(targets);
    expect(log).toEqual(['reconcile category *', 'reconcile page p1', 'compile a,b']);
  });

  it('names a type once when every address of it is asked for, whatever ids came with it', async () => {
    const { log, targets } = recorder();
    const batch = new ChangeBatch();
    batch.reconcile('category', ['c1']);
    batch.reconcile('category', ['*']);
    batch.reconcile('category', ['c2']);
    await batch.flush(targets);
    expect(log).toEqual(['reconcile category *']);
  });

  it('compiles every channel when one event could not name its own', async () => {
    const { log, targets } = recorder();
    const batch = new ChangeBatch();
    batch.compile(['a']);
    batch.compile(null);
    await batch.flush(targets);
    batch.compile(['b']);
    await batch.flush(targets);
    expect(log).toEqual(['compile every', 'compile b']);
  });

  it('asks for no compile and no reconcile that no event named', async () => {
    const { log, targets } = recorder();
    const batch = new ChangeBatch();
    batch.reconcile('category', []);
    await batch.flush(targets);
    expect(log).toEqual([]);
  });

  it('lets a commit whose changes another signal took wait until they are asked for', async () => {
    const { log, targets } = recorder();
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const batch = new ChangeBatch();
    batch.compile(['a']);
    void batch.flush({ ...targets, schedule: async (ids) => (await held, targets.schedule(ids)) });
    const second = batch.flush(targets).then(() => log.push('second answered'));
    release();
    await second;
    expect(log).toEqual(['compile a', 'second answered']);
  });

  it('asks for what is collected after a failed flush', async () => {
    const { log, targets } = recorder();
    const batch = new ChangeBatch();
    batch.compile(['a']);
    await expect(batch.flush({ ...targets, schedule: async () => Promise.reject(new Error('redis')) })).rejects.toThrow('redis');
    batch.compile(['b']);
    await batch.flush(targets);
    expect(log).toEqual(['compile b']);
  });
});
