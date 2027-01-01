import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import { TRANSLATIONS_CHANGED_CHANNEL, TranslationSnapshotStore } from './translation-snapshot.js';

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

/** An entity manager whose bundle read waits until `release()`; the revision and its overrides answer at once. */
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
    if (sql.includes('"translation_override_revision"')) {
      return [{ revision: 1, namespace: null, key: null, shape: null, forms: null, status: null }];
    }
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

  it('keeps the last writer of each key on the language snapshot, and drops a namespace that is off', async () => {
    const store = new TranslationSnapshotStore({
      em,
      isPresent: (namespace) => namespace !== 'returns',
    });
    store.setOverlaySources([
      overlay,
      {
        overlayId: 'ovl_b',
        dependencies: [],
        files: new Map<string, Map<string, Record<string, string>>>([
          ['orders', new Map([['pl', { status: 'open' }]])],
          ['returns', new Map([['pl', { title: 'R' }]])],
        ]),
      },
    ]);
    const snapshot = await store.get('pl');
    expect(snapshot.overlay.get('orders')).toEqual({ title: 'A', status: 'open' });
    expect(snapshot.overlayOwners.get('orders')).toEqual({ title: 'ovl_a', status: 'ovl_b' });
    expect(snapshot.overlay.has('returns')).toBe(false);
    expect(snapshot.overlayOwners.has('returns')).toBe(false);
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

/**
 * Review of #2443 — `languages.changed` reaches only the EventBus of the
 * process that wrote, so that process tells the others over the translations
 * channel and each re-reads its enabled set.
 */
describe('TranslationSnapshotStore — a change of the enabled languages reaches every process', () => {
  const em = () => ({ execute: async () => [] }) as unknown as EntityManager;

  it('publishes a languages signal on the translations channel', async () => {
    const sent: Array<[string, string]> = [];
    const store = new TranslationSnapshotStore({
      em,
      publisher: { publish: async (channel, message) => sent.push([channel, message]) },
    });
    await store.publishLanguagesChanged();
    expect(sent).toHaveLength(1);
    expect(sent[0]![0]).toBe(TRANSLATIONS_CHANGED_CHANNEL);
    expect(JSON.parse(sent[0]![1])).toMatchObject({ languages: true });
  });

  it("re-reads the languages on another process's signal, and not on its own", async () => {
    let refreshed = 0;
    const sent: string[] = [];
    const a = new TranslationSnapshotStore({ em, publisher: { publish: async (_c, m) => sent.push(m) } });
    const b = new TranslationSnapshotStore({ em, onLanguagesChanged: () => void (refreshed += 1) });
    await a.publishLanguagesChanged();
    b.handleMessage(sent[0]!);
    expect(refreshed).toBe(1);
    // Redis echoes a message to its publisher too; the origin tells it apart.
    const own: string[] = [];
    const self = new TranslationSnapshotStore({
      em,
      publisher: { publish: async (_c, m) => own.push(m) },
      onLanguagesChanged: () => void (refreshed += 10),
    });
    await self.publishLanguagesChanged();
    self.handleMessage(own[0]!);
    expect(refreshed).toBe(1);
  });

  it('keeps the snapshots it holds on a languages signal', async () => {
    let reads = 0;
    const execute = async (sql: string): Promise<unknown[]> => {
      if (sql.includes('"translation_bundles"')) reads += 1;
      return [];
    };
    const store = new TranslationSnapshotStore({ em: () => ({ execute }) as unknown as EntityManager });
    await store.get('pl');
    store.handleMessage(JSON.stringify({ languages: true, origin: 'another-process' }));
    await store.get('pl');
    expect(reads).toBe(1);
  });
});

describe('TranslationSnapshotStore — only enabled languages get a snapshot', () => {
  it('answers an empty snapshot for a language that is not enabled, without reading or keeping one', async () => {
    let reads = 0;
    const execute = async (sql: string): Promise<unknown[]> => {
      if (sql.includes('"translation_bundles"')) reads += 1;
      return [];
    };
    const store = new TranslationSnapshotStore({
      em: () => ({ execute }) as unknown as EntityManager,
      isLanguageEnabled: (language) => language === 'en' || language === 'pl',
    });
    const snapshot = await store.get('zz');
    expect(snapshot.bundles.size).toBe(0);
    expect(snapshot.instance.size).toBe(0);
    expect(reads).toBe(0);
    await store.get('pl');
    expect(reads).toBe(1);
  });
});

/**
 * Spec 206 (FR-055, WP-6 review) — a full drop is announced too. A derived cache (the palette)
 * cannot see a Redis reconnect, an unreadable message or a reset after a reconcile, so each of
 * them emits `i18n.translations.changed` with `scope: 'all'`, on which the consumer drops
 * everything.
 */
describe('TranslationSnapshotStore — a full drop announces scope all', () => {
  function storeWithEvents(): { store: TranslationSnapshotStore; events: unknown[] } {
    const events: unknown[] = [];
    const store = new TranslationSnapshotStore({
      em: () => ({ execute: async () => [] }) as unknown as EntityManager,
      emit: (event) => events.push(event),
    });
    return { store, events };
  }

  it('on a message it cannot read', () => {
    const { store, events } = storeWithEvents();
    store.handleMessage('not json');
    expect(events).toEqual([{ scope: 'all' }]);
  });

  it('on a reset published after a reconcile', async () => {
    const { store, events } = storeWithEvents();
    await store.publishReset();
    expect(events).toEqual([{ scope: 'all' }]);
  });

  it('on a reconnect of the subscriber', async () => {
    const { store, events } = storeWithEvents();
    const listeners = new Map<string, (...args: never[]) => void>();
    const subscriber = {
      status: 'ready',
      on: (event: string, listener: (...args: never[]) => void) => {
        listeners.set(event, listener);
        return subscriber;
      },
      once: () => subscriber,
      subscribe: async () => 1,
    };
    await store.start(subscriber as never);
    events.length = 0;
    listeners.get('ready')!();
    expect(events).toEqual([{ scope: 'all' }]);
  });
});

/**
 * Issue #3957 — the shared subscriber connection still delivers while a composition is being
 * disposed, and the EventBus the store announces on is then gone. The announcement threw, the
 * handler's own `catch` announced again, and the process was left with an unhandled rejection.
 */
describe('TranslationSnapshotStore — closed with its container', () => {
  async function disposedStore(): Promise<{
    receive: (event: 'message' | 'ready', ...args: unknown[]) => void;
    store: TranslationSnapshotStore;
    announced: () => number;
    rejections: unknown[];
    stop: () => void;
  }> {
    let disposed = false;
    let calls = 0;
    const store = new TranslationSnapshotStore({
      em: () => ({ execute: async () => [] }) as unknown as EntityManager,
      emit: () => {
        calls += 1;
        if (disposed) throw new Error("Could not resolve 'eventBus'. Container has been disposed.");
      },
    });
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const subscriber = {
      status: 'ready',
      on: (event: string, listener: (...args: unknown[]) => void) => {
        listeners.set(event, listener);
        return subscriber;
      },
      once: () => subscriber,
      subscribe: async () => 1,
    };
    await store.start(subscriber as never);
    disposed = true;
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => void rejections.push(reason);
    process.on('unhandledRejection', onRejection);
    return {
      receive: (event, ...args) => listeners.get(event)!(...args),
      store,
      announced: () => calls,
      rejections,
      stop: () => void process.off('unhandledRejection', onRejection),
    };
  }
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));
  const RESET = JSON.stringify({ reset: true, origin: 'another process' });

  it('ignores a message and a reconnect that arrive afterwards', async () => {
    const { receive, store, announced, rejections, stop } = await disposedStore();
    try {
      store.close();
      receive('message', TRANSLATIONS_CHANGED_CHANNEL, RESET);
      store.handleMessage('not json');
      receive('ready');
      await settle();
      expect(announced()).toBe(0);
      expect(rejections).toEqual([]);
    } finally {
      stop();
    }
  });

  it('leaves no rejection when it is closed while a message is being handled', async () => {
    const { receive, store, rejections, stop } = await disposedStore();
    try {
      receive('message', TRANSLATIONS_CHANGED_CHANNEL, RESET);
      store.close();
      await settle();
      expect(rejections).toEqual([]);
    } finally {
      stop();
    }
  });
});
