import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import { TranslationSnapshotStore } from './translation-snapshot.js';

/**
 * Spec 206 (FR-050, `plan.md` § Cache design) — a cold or just-invalidated
 * snapshot is filled once, however many lookups arrive while it is being read.
 * Without that, every reset sends each concurrent `translate()` and bundle
 * request to read every bundle row of the language.
 */

interface Gate {
  readonly bundleReads: () => number;
  readonly release: () => void;
  readonly em: () => EntityManager;
}

/** An entity manager whose bundle read waits until `release()`; overrides and the sequence answer at once. */
function gatedEm(): Gate {
  let reads = 0;
  let open!: () => void;
  let gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const execute = async (sql: string): Promise<unknown[]> => {
    if (sql.includes('"translation_bundles"')) {
      reads += 1;
      await gate;
      return [{ module_id: 'orders', entries: { title: `read ${reads}` }, version: reads }];
    }
    if (sql.includes('translation_overrides_revision_seq')) return [{ last_value: 1, is_called: true }];
    return [];
  };
  return {
    bundleReads: () => reads,
    release: () => {
      open();
      gate = Promise.resolve();
    },
    em: () => ({ execute }) as unknown as EntityManager,
  };
}

describe('TranslationSnapshotStore — one fill per language at a time', () => {
  it('shares one read between concurrent lookups of a cold language', async () => {
    const db = gatedEm();
    const store = new TranslationSnapshotStore({ em: db.em });
    const pending = Array.from({ length: 5 }, () => store.get('pl'));
    db.release();
    const snapshots = await Promise.all(pending);
    expect(db.bundleReads()).toBe(1);
    expect(new Set(snapshots).size).toBe(1);
  });

  it('reads each language on its own', async () => {
    const db = gatedEm();
    const store = new TranslationSnapshotStore({ em: db.em });
    const pending = [store.get('pl'), store.get('en'), store.get('pl')];
    db.release();
    await Promise.all(pending);
    expect(db.bundleReads()).toBe(2);
  });

  it('does not hand a lookup after an invalidation the fill the invalidation overtook', async () => {
    const db = gatedEm();
    const store = new TranslationSnapshotStore({ em: db.em });
    const before = store.get('pl');
    store.invalidate('pl');
    const after = store.get('pl');
    db.release();
    const [stale, fresh] = await Promise.all([before, after]);
    expect(db.bundleReads()).toBe(2);
    expect(fresh).not.toBe(stale);
    expect(fresh.bundles.get('orders')).toEqual({ title: 'read 2' });
  });

  it('reads again after a failed fill', async () => {
    let calls = 0;
    const execute = async (sql: string): Promise<unknown[]> => {
      if (sql.includes('"translation_bundles"')) {
        calls += 1;
        if (calls === 1) throw new Error('connection lost');
        return [];
      }
      return [];
    };
    const store = new TranslationSnapshotStore({ em: () => ({ execute }) as unknown as EntityManager });
    await expect(store.get('pl')).rejects.toThrow('connection lost');
    await expect(store.get('pl')).resolves.toMatchObject({ language: 'pl' });
    expect(calls).toBe(2);
  });
});

describe('TranslationSnapshotStore — the overlay layer is merged once per invalidation', () => {
  const overlay = {
    overlayId: 'ovl_a',
    dependencies: [],
    files: new Map([['orders', new Map([['pl', { title: 'A' }]])]]),
  };
  const em = () => ({ execute: async () => [] }) as unknown as EntityManager;

  it('answers repeated lookups from one merge', () => {
    const store = new TranslationSnapshotStore({ em });
    store.setOverlaySources([overlay]);
    const first = store.overlayFor('pl', 'orders');
    expect(first).toEqual({ title: 'A' });
    expect(store.overlayFor('pl', 'orders')).toBe(first);
  });

  it('merges again after an invalidation (a module-state change moves presence)', () => {
    let present = true;
    const store = new TranslationSnapshotStore({ em, isPresent: () => present });
    store.setOverlaySources([overlay]);
    expect(store.overlayFor('pl', 'orders')).toEqual({ title: 'A' });
    present = false;
    store.invalidateAll();
    expect(store.overlayFor('pl', 'orders')).toBeUndefined();
  });
});
