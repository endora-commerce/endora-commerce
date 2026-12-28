import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CompiledRedirectMap } from '@endora-commerce/contracts';
import { RedirectCompileService, type CompileServiceDeps } from './compile-service.js';
import type { CompilerRule } from './compiler.js';
import type { RedirectMapStore } from './map-store.js';

/**
 * `specs/213-url-redirects/` T038, review of PR #2735 (S1, S2) — the compile service's ordering:
 * a compile asked for while one is running never answers from that running one's rule read, and a
 * slower process never leaves an older compile in the serving copy.
 */

const CHANNEL = '21300000-0000-4000-8000-0000000000a1';

function rule(id: string, source: string): CompilerRule {
  return {
    id,
    salesChannelId: CHANNEL,
    languageCode: null,
    matchType: 'exact',
    sourcePath: source,
    sourcePathFolded: source.toLowerCase(),
    sourceQuery: null,
    queryHandling: 'ignore',
    applies: 'always',
    statusCode: 301,
    targetKind: 'path',
    targetPath: '/to',
    targetUrl: null,
    targetEntityType: null,
    targetEntityId: null,
    keepRemainder: false,
    enabled: true,
    origin: 'manual',
    createdAt: new Date(Date.UTC(2026, 0, 1)),
    updatedAt: new Date(Date.UTC(2026, 0, 1)),
  };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** The database as two processes share it: the rules, the state row, one advisory lock per channel. */
class FakeDatabase {
  rules: CompilerRule[] = [];
  state: Record<string, unknown> | null = null;
  #lock: Promise<void> = Promise.resolve();
  /** Awaited inside each rule read, in call order; lets a test hold a compile mid-transaction. */
  readonly readGates: Promise<void>[] = [];

  em(): EntityManager {
    const db = this;
    return {
      async transactional<T>(body: (tx: unknown) => Promise<T>): Promise<T> {
        let release: () => void = () => undefined;
        const tx = {
          async execute(sql: string): Promise<unknown[]> {
            if (sql.includes('pg_advisory_xact_lock')) {
              const previous = db.#lock;
              const mine = deferred();
              db.#lock = previous.then(() => mine.promise);
              await previous;
              release = mine.resolve;
            }
            return [];
          },
          async find(): Promise<CompilerRule[]> {
            const snapshot = db.rules.map((r) => ({ ...r }));
            const gate = db.readGates.shift();
            if (gate !== undefined) await gate;
            return snapshot;
          },
          async findOne(): Promise<unknown> {
            return db.state;
          },
          create(_entity: unknown, data: Record<string, unknown>): Record<string, unknown> {
            db.state = { ...data };
            return db.state;
          },
          async flush(): Promise<void> {
            return undefined;
          },
        };
        try {
          return await body(tx);
        } finally {
          // The commit: the advisory lock goes with the transaction.
          release();
        }
      },
    } as unknown as EntityManager;
  }
}

/** The serving copy; `writeGates` hold a write in call order. */
class FakeStore {
  publicMap: CompiledRedirectMap | null = null;
  readonly writeGates: Promise<void>[] = [];
  async read(): Promise<CompiledRedirectMap | null> {
    return this.publicMap;
  }
  async write(_channelId: string, tiers: { publicMap?: CompiledRedirectMap }): Promise<void> {
    const gate = this.writeGates.shift();
    if (gate !== undefined) await gate;
    if (tiers.publicMap !== undefined) this.publicMap = tiers.publicMap;
  }
  async forget(): Promise<void> {
    this.publicMap = null;
  }
}

function service(db: FakeDatabase, store: FakeStore, extra: Partial<CompileServiceDeps> = {}): RedirectCompileService {
  const deps: CompileServiceDeps = {
    emFactory: () => db.em(),
    channels: async () => [
      { id: CHANNEL, active: true, anonymousAccess: true, defaultLanguage: 'en-US', prefixDefaultLanguage: false, languages: ['en-US'] },
    ],
    validator: {
      allowedHosts: async () => ({ hosts: [], channelByHost: new Map() }),
      caseSensitivity: async () => new Map(),
    } as unknown as CompileServiceDeps['validator'],
    settings: { getMany: async () => new Map() },
    sources: { list: () => [], lookup: () => null },
    store: store as unknown as RedirectMapStore,
    emit: () => undefined,
    ...extra,
  };
  return new RedirectCompileService(deps);
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('RedirectCompileService ordering (213 T038; PR #2735 review S1, S2)', () => {
  it('answers a compile asked for while one runs from a rule read that begins after the ask', async () => {
    const db = new FakeDatabase();
    const store = new FakeStore();
    const compiles = service(db, store);
    const held = deferred();
    db.readGates.push(held.promise);

    const first = compiles.compile(CHANNEL);
    await tick(); // the first compile has read the rules (none) and is held
    db.rules.push(rule('new-rule', '/new'));
    const second = compiles.compile(CHANNEL);
    const third = compiles.compile(CHANNEL);
    held.resolve();

    expect((await first)?.publicMap.rules.id).toEqual([]);
    expect((await second)?.publicMap.rules.id).toEqual(['new-rule']);
    // A third ask while the second waits shares the second.
    expect(third).toBe(second);
    expect(store.publicMap?.rules.id).toEqual(['new-rule']);
  });

  it('starts one compile for many asks made while nothing runs', async () => {
    const db = new FakeDatabase();
    const compiles = service(db, new FakeStore());
    const a = compiles.compile(CHANNEL);
    const b = compiles.compile(CHANNEL);
    expect(b).toBe(a);
    await a;
  });

  it('never leaves an older compile in the serving copy when its process writes late', async () => {
    const db = new FakeDatabase();
    const store = new FakeStore();
    const slow = service(db, store);
    const fast = service(db, store);
    const slowWrite = deferred();
    store.writeGates.push(slowWrite.promise);

    // Process A compiles the rules as they were; its write to Redis is slow.
    const older = slow.compile(CHANNEL);
    await tick();
    // A rule commits; process B compiles it.
    db.rules.push(rule('newer-rule', '/newer'));
    const newer = fast.compile(CHANNEL);
    await tick();
    slowWrite.resolve();
    await Promise.all([older, newer]);

    expect(store.publicMap?.rules.id).toEqual(['newer-rule']);
  });
});

describe('RedirectCompileService.forget (issue #3068)', () => {
  it('drops the copy, and the one a compile already running writes after the drop', async () => {
    const db = new FakeDatabase();
    const store = new FakeStore();
    const compiles = service(db, store);
    const held = deferred();
    db.readGates.push(held.promise);

    const running = compiles.compile(CHANNEL);
    await tick(); // it has read what it compiles from, and is held
    const forgotten = compiles.forget([CHANNEL]);
    held.resolve();
    await running;
    await forgotten;

    expect(store.publicMap).toBeNull();
  });

  it('starts no compile: the next read does, once', async () => {
    const db = new FakeDatabase();
    const store = new FakeStore();
    const compiles = service(db, store);
    await Promise.all([compiles.forget([CHANNEL]), compiles.forget([CHANNEL]), compiles.forget([CHANNEL])]);
    expect(db.state).toBeNull();
    db.rules.push(rule('kept', '/kept'));
    expect((await compiles.publicMap(CHANNEL)).rules.id).toEqual(['kept']);
  });
});

describe('RedirectCompileService and the reconcile warning (213 T089, S5)', () => {
  it("keeps the channel's automatic_overflow warning as the record Command left it, and rewrites its own", async () => {
    const db = new FakeDatabase();
    db.state = {
      salesChannelId: CHANNEL,
      revision: '1',
      publicHash: '0'.repeat(64),
      lazyHash: '0'.repeat(64),
      warnings: [
        { ruleId: 'gone-rule', code: 'disabled' },
        { ruleId: null, code: 'automatic_overflow', count: 3 },
      ],
    };
    await service(db, new FakeStore()).compile(CHANNEL);
    expect(db.state?.['warnings']).toEqual([{ ruleId: null, code: 'automatic_overflow', count: 3 }]);
  });
});

/**
 * Issue #3113 — a module switched while no backend process runs. The serving copy outlives the
 * process in Redis, so a process that starts compares the set of address-source owners each copy
 * was compiled with against the owners present now, and drops the copies that differ.
 */
describe('RedirectCompileService and the owners a copy was compiled with (issue #3113)', () => {
  class StampStore extends FakeStore {
    owners: readonly string[] | null = null;
    forgets = 0;
    failRead = false;
    override async write(channelId: string, tiers: { publicMap?: CompiledRedirectMap }, owners?: readonly string[]): Promise<void> {
      await super.write(channelId, tiers);
      this.owners = owners ?? null;
    }
    override async forget(): Promise<void> {
      await super.forget();
      this.owners = null;
      this.forgets += 1;
    }
    async readOwners(channelIds: readonly string[]): Promise<Array<readonly string[] | null>> {
      if (this.failRead) throw new Error('redis down');
      return channelIds.map(() => this.owners);
    }
  }

  function stamped(db: FakeDatabase, store: StampStore, present: { owners: string[] }) {
    return service(db, store, { presentOwners: () => present.owners });
  }

  it('writes the owners present when the compile began, sorted', async () => {
    const db = new FakeDatabase();
    const store = new StampStore();
    const compiles = stamped(db, store, { owners: ['cms', 'catalog', 'cms'] });
    await compiles.compile(CHANNEL);
    expect(store.owners).toEqual(['catalog', 'cms']);
  });

  it('writes the owners taken before the sources were read, so a switch during the compile reads as different', async () => {
    const db = new FakeDatabase();
    const store = new StampStore();
    const present = { owners: ['catalog', 'cms'] };
    const compiles = stamped(db, store, present);
    const held = deferred();
    db.readGates.push(held.promise);
    const running = compiles.compile(CHANNEL);
    await tick();
    present.owners = ['catalog'];
    held.resolve();
    await running;
    expect(store.owners).toEqual(['catalog', 'cms']);
    expect(await compiles.forgetChangedSinceCompile([CHANNEL])).toEqual([CHANNEL]);
  });

  it('drops at start a copy compiled with other owners, and keeps one compiled with the same', async () => {
    const db = new FakeDatabase();
    const store = new StampStore();
    const present = { owners: ['catalog', 'cms'] };
    const compiles = stamped(db, store, present);
    await compiles.compile(CHANNEL);

    expect(await compiles.forgetChangedSinceCompile([CHANNEL])).toEqual([]);
    expect(store.publicMap).not.toBeNull();

    present.owners = ['catalog']; // cms switched off from the command line while nothing ran
    expect(await compiles.forgetChangedSinceCompile([CHANNEL])).toEqual([CHANNEL]);
    expect(store.publicMap).toBeNull();
  });

  it('drops a copy written before owners were recorded', async () => {
    const db = new FakeDatabase();
    const store = new StampStore();
    const compiles = stamped(db, store, { owners: ['catalog'] });
    store.publicMap = { rules: { id: [] } } as unknown as CompiledRedirectMap;
    expect(await compiles.forgetChangedSinceCompile([CHANNEL])).toEqual([CHANNEL]);
  });

  it('reaches the caller when the owners cannot be read, and drops nothing', async () => {
    const db = new FakeDatabase();
    const store = new StampStore();
    const compiles = stamped(db, store, { owners: ['catalog'] });
    await compiles.compile(CHANNEL);
    store.failRead = true;
    await expect(compiles.forgetChangedSinceCompile([CHANNEL])).rejects.toThrow('redis down');
    expect(store.forgets).toBe(0);
  });
});
