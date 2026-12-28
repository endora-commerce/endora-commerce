import { expect } from 'vitest';
import type { TrackedAddress, UrlAddressSource } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { PoolClient } from 'pg';
import type { BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` — the driven interleavings around `url_redirects:rules`, shared by
 * `rules-lock.test.ts` and `concurrent-case-variants.test.ts`. A test holds the lock in an open
 * transaction on a second connection, makes there the change a concurrent writer would make, waits
 * until the write under test is seen waiting for the lock in `pg_locks` — a backend of this app's
 * own pool, not any session of the database — and only then commits.
 *
 * The lock key is the one `UR/src/backend/services/natural-key.ts` (`lockRules`) takes.
 */

export const RULES_LOCK_KEY = 'url_redirects:rules';
export const LOCK_SQL = 'select pg_advisory_xact_lock(hashtextextended(?, 0))';

export interface RulesLockHarness {
  /**
   * Holds the lock on a second connection in an open transaction, runs `change` there, and commits
   * once `write()` is seen waiting for the lock — after `whenWaiting`, when given. Answers the
   * write's response.
   */
  whileHeld<T>(change: (holder: EntityManager) => Promise<void>, write: () => Promise<T>, whenWaiting?: () => Promise<void>): Promise<T>;
  /**
   * Holds the lock on a second connection until `write()` settles or `withinMs` passes, then rolls
   * the holder back. Answers the write's response, or `'still waiting'` when it had not settled.
   */
  heldThroughout<T>(write: () => Promise<T>, withinMs: number): Promise<T | 'still waiting'>;
}

export function rulesLockHarness(h: BackendServerHandle): RulesLockHarness {
  /**
   * Records the backend of every connection this app's own pool hands out from now on — the write
   * under test's among them. A session of another suite waiting on the same lock is not one of
   * them (review of #2726 delta, D2).
   */
  async function trackAppBackends(): Promise<{ pids: ReadonlySet<number>; stop(): void }> {
    const pool = await h.em().getConnection().getNativeClient();
    const pids = new Set<number>();
    // `processID` is the server process the client is connected to, as `pg_backend_pid()` answers it.
    const onAcquire = (client: PoolClient) => {
      const pid = (client as PoolClient & { processID?: number | null }).processID;
      if (typeof pid === 'number') pids.add(pid);
    };
    pool.on('acquire', onAcquire);
    return { pids, stop: () => void pool.off('acquire', onAcquire) };
  }

  /** How many of `pids` wait for `url_redirects:rules` in this database. */
  async function waitingForRulesLock(pids: ReadonlySet<number>): Promise<number> {
    if (pids.size === 0) return 0;
    const list = [...pids];
    const rows = await h
      .em()
      .fork()
      .getConnection()
      .execute<Array<{ n: number }>>(
        `select count(*)::int as n from pg_locks l
          where l.locktype = 'advisory' and not l.granted and l.objsubid = 1
            and l.database = (select oid from pg_database where datname = current_database())
            and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended(?, 0)
            and l.pid in (${list.map(() => '?').join(', ')})`,
        [RULES_LOCK_KEY, ...list],
      );
    return rows[0]!.n;
  }

  /** Polls until one of this app's backends waits for the lock or `pending` settles; answers whether one waited. */
  async function waitsForLock(pending: Promise<unknown>, pids: ReadonlySet<number>): Promise<boolean> {
    let settled = false;
    void pending.then(
      () => (settled = true),
      () => (settled = true),
    );
    for (let i = 0; i < 200 && !settled; i += 1) {
      if ((await waitingForRulesLock(pids)) > 0) return !settled;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }

  return {
    async whileHeld<T>(change: (holder: EntityManager) => Promise<void>, write: () => Promise<T>, whenWaiting?: () => Promise<void>): Promise<T> {
      const holder = h.em().fork();
      await holder.begin();
      let pending: Promise<T> | undefined;
      try {
        await holder.execute(LOCK_SQL, [RULES_LOCK_KEY]);
        await change(holder);
        const app = await trackAppBackends();
        try {
          pending = write();
          expect(await waitsForLock(pending, app.pids), 'the write did not wait for url_redirects:rules').toBe(true);
        } finally {
          app.stop();
        }
        await whenWaiting?.();
        await holder.commit();
      } catch (error) {
        await holder.rollback().catch(() => undefined);
        if (pending !== undefined) await pending.catch(() => undefined);
        throw error;
      }
      return pending;
    },

    async heldThroughout<T>(write: () => Promise<T>, withinMs: number): Promise<T | 'still waiting'> {
      const holder = h.em().fork();
      await holder.begin();
      try {
        await holder.execute(LOCK_SQL, [RULES_LOCK_KEY]);
        const pending = write();
        let timer: NodeJS.Timeout | undefined;
        const outcome = await Promise.race([
          pending,
          new Promise<'still waiting'>((resolve) => {
            timer = setTimeout(() => resolve('still waiting'), withinMs);
          }),
        ]);
        clearTimeout(timer);
        if (outcome === 'still waiting') {
          // Let the write finish once the lock is gone, so it leaves nothing open behind the test.
          await holder.rollback();
          await pending.catch(() => undefined);
        }
        return outcome;
      } finally {
        if (holder.isInTransaction()) await holder.rollback().catch(() => undefined);
      }
    },
  };
}

/**
 * CMS pages for the automatic-redirect tests (213 T086a, T088): published, active, carrying content
 * in each of their languages, bound to the given channels at their slug. Renamed by SQL, as a save
 * whose change event was lost would leave them.
 */
export interface CmsPageSeeder {
  page(
    id: string,
    slug: string,
    options?: { languages?: string[]; channels?: string[]; translations?: Record<string, { slug: string }>; parent?: string },
  ): Promise<void>;
  /** The page's slug on every channel it is bound to, and its own. */
  rename(id: string, slug: string): Promise<void>;
  /** Removes the given pages and their bindings. */
  remove(ids: readonly string[]): Promise<void>;
}

export function cmsPageSeeder(h: BackendServerHandle, defaultChannels: readonly string[]): CmsPageSeeder {
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  return {
    async page(id, slug, options = {}) {
      const languages = options.languages ?? ['en-US'];
      const content = { languages: Object.fromEntries(languages.map((l) => [l, { root: { props: {} }, content: [] }])) };
      await sql(
        `insert into cms_pages
          (id, path, status, title, body, published_at, archived_at, created_at, updated_at,
           name, slug, active, description, meta_title, meta_description, meta_keywords, content, languages, translations, version,
           parent_page_id, parent_path_in_url)
         values (?, ?, 'published', '{"en-US":"t"}'::jsonb, '{"en-US":""}'::jsonb, now(), null, now(), now(), ?, ?, true, null,
                 '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, ?::jsonb, ?::jsonb, ?::jsonb, 1, ?, ?)`,
        [
          id,
          `${slug}-${id.slice(0, 8)}`,
          `Page ${slug}`,
          slug,
          JSON.stringify(content),
          JSON.stringify(languages),
          JSON.stringify(options.translations ?? {}),
          options.parent ?? null,
          options.parent !== undefined,
        ],
      );
      for (const channel of options.channels ?? defaultChannels) {
        await sql(`insert into cms_page_sales_channels (page_id, sales_channel_id, slug) values (?, ?, ?)`, [id, channel, slug]);
      }
    },
    async rename(id, slug) {
      await sql(`update cms_page_sales_channels set slug = ? where page_id = ?`, [slug, id]);
      await sql(`update cms_pages set slug = ?, updated_at = now() where id = ?`, [slug, id]);
    },
    async remove(ids) {
      if (ids.length === 0) return;
      const list = ids.map(() => '?').join(',');
      await sql(`delete from cms_page_sales_channels where page_id in (${list})`, [...ids]);
      await sql(`update cms_pages set parent_page_id = null where id in (${list})`, [...ids]);
      await sql(`delete from cms_pages where id in (${list})`, [...ids]);
    },
  };
}

/**
 * Confines the automatic-redirect reconcile of a file's own server to the file's own channels and
 * entities (213 T041b review). The database is shared with parallel files, and a tracking source
 * answers whatever it finds there: `category` has an address on **every** active channel, so a pass
 * would otherwise record known addresses, and sometimes rules, for other files' categories.
 *
 * Every registered tracking source's `listAddresses` and `addressesOf` are wrapped. On a channel the
 * file does not own, `listAddresses` answers an empty last page without reading; on one it owns,
 * the real read runs and only the file's own ids are kept, so the owner's paging is still exercised.
 * `addressesOf` keeps the file's own ids on the file's own channels. Nothing else reaches the known
 * addresses or the record Command, so an `afterAll` that deletes by the file's channels removes
 * everything a run wrote. `ownIds` is read on every call, for ids created during the run.
 */
export function confineReconcile(h: BackendServerHandle, scope: { readonly channelIds: readonly string[]; readonly ownIds: () => Iterable<string> }): void {
  const channels = new Set(scope.channelIds);
  const keep = (items: readonly TrackedAddress[]): TrackedAddress[] => {
    const own = new Set(scope.ownIds());
    return items.filter((a) => channels.has(a.salesChannelId) && own.has(a.entityId));
  };
  const registry = h.container.resolve<{ registered(): ReadonlyArray<{ source: UrlAddressSource }> }>('urlAddressSourceRegistry');
  for (const { source } of registry.registered()) {
    const list = source.listAddresses;
    const of = source.addressesOf;
    if (!source.tracksMoves || list === undefined || of === undefined) continue;
    const tracking = source as { listAddresses: typeof list; addressesOf: typeof of };
    tracking.listAddresses = async (channelId, cursor, limit) => {
      if (!channels.has(channelId)) return { items: [], next: null };
      const page = await list.call(source, channelId, cursor, limit);
      return { items: keep(page.items), next: page.next };
    };
    tracking.addressesOf = async (ids, options) => keep(await of.call(source, ids, options));
  }
}
