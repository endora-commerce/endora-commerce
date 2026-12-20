import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  URL_REDIRECT_NOT_FOUND_NEW_PER_WINDOW,
  URL_REDIRECT_NOT_FOUND_PATH_MAX,
  URL_REDIRECT_NOT_FOUND_PER_CHANNEL,
  URL_REDIRECT_TELEMETRY_STORED_MAX,
} from '@endora-commerce/contracts';
import type { EvictionCandidate } from '../services/not-found-eviction.js';
import { RULE_HITS_STATEMENT, type NotFoundTable, type NotFoundUpsertRow, type RuleHitRow } from '../services/not-found-log.js';
import type { NotFoundAggregate, RuleHitAggregate, TelemetryAggregates } from '../services/telemetry.service.js';
import {
  MAINTENANCE_DAILY_TASKS,
  MAINTENANCE_TELEMETRY_JOB,
  MAINTENANCE_TELEMETRY_PATTERN,
  NOT_FOUND_RETENTION_DEFAULT_DAYS,
  expireNotFoundPaths,
  persistTelemetry,
} from './maintenance.worker.js';

/**
 * `specs/213-url-redirects/` T095 (ruling OQ-4; research R-10, R-15; review 6) — the telemetry
 * task of the maintenance worker, every five minutes: the Redis aggregates move into
 * `url_redirect_not_found_paths` (path, hits, first seen, last seen) and into the rules' hit
 * counters; at most 2 000 new paths per channel per window, the rest counted as dropped; each
 * channel trimmed to 20 000 paths through `selectEvictions`. The daily task deletes paths unseen
 * for `url_redirects.not_found_retention_days` (90 by default). Nothing about a visitor is stored.
 *
 * The rule counters are written by {@link RULE_HITS_STATEMENT}, a raw `update` that moves neither
 * `version` nor `updated_at`; that an operator's `PATCH` with the version read before a flush still
 * succeeds is proven on Postgres in `backend/test/integration/url_redirects/not-found-log.test.ts`.
 */

const A = '21300000-0000-4000-8000-0000000095a1';
const B = '21300000-0000-4000-8000-0000000095b1';
const RULE_1 = '21300000-0000-4000-8000-000000009501';
const RULE_2 = '21300000-0000-4000-8000-000000009502';
const NOW = new Date('2026-12-19T12:00:00.000Z');
const DAY = 24 * 60 * 60_000;
const at = (offsetMs: number): Date => new Date(NOW.getTime() + offsetMs);

interface StoredPath extends NotFoundUpsertRow {
  readonly id: string;
  readonly channelId: string;
}

function harness(input: { hits?: RuleHitAggregate[]; notFound?: Record<string, NotFoundAggregate[]>; stored?: StoredPath[] } = {}) {
  const pendingHits = [...(input.hits ?? [])];
  const pendingPaths = new Map(Object.entries(input.notFound ?? {}).map(([channel, rows]) => [channel, [...rows]]));
  const dropped = new Map<string, number>();
  const finished: string[] = [];
  const aggregates: TelemetryAggregates = {
    async takeHits() {
      return { entries: pendingHits.splice(0), done: async () => void finished.push('hits') };
    },
    async takeNotFound(channelId) {
      const entries = pendingPaths.get(channelId) ?? [];
      pendingPaths.delete(channelId);
      return { entries, done: async () => void finished.push(channelId) };
    },
    async addDropped(channelId, count) {
      dropped.set(channelId, (dropped.get(channelId) ?? 0) + count);
    },
  };

  let rows: StoredPath[] = [...(input.stored ?? [])];
  const ruleHits: RuleHitRow[] = [];
  let seq = 0;
  const table: NotFoundTable = {
    async existingPaths(channelId, paths) {
      const wanted = new Set(paths);
      return new Set(rows.filter((r) => r.channelId === channelId && wanted.has(r.path)).map((r) => r.path));
    },
    async upsert(channelId, upserts) {
      for (const u of upserts) {
        const i = rows.findIndex((r) => r.channelId === channelId && r.path === u.path);
        const current = rows[i];
        if (current === undefined) {
          rows.push({ ...u, id: `p-${(seq += 1)}`, channelId });
        } else {
          rows[i] = {
            ...current,
            hits: current.hits + u.hits,
            firstSeenAt: current.firstSeenAt < u.firstSeenAt ? current.firstSeenAt : u.firstSeenAt,
            lastSeenAt: current.lastSeenAt > u.lastSeenAt ? current.lastSeenAt : u.lastSeenAt,
          };
        }
      }
    },
    async count(channelId) {
      return rows.filter((r) => r.channelId === channelId).length;
    },
    async evictionCandidates(channelId): Promise<EvictionCandidate[]> {
      return rows.filter((r) => r.channelId === channelId).map((r) => ({ id: r.id, path: r.path, hits: r.hits, lastSeenAt: r.lastSeenAt }));
    },
    async deleteIds(ids) {
      const gone = new Set(ids);
      const before = rows.length;
      rows = rows.filter((r) => !gone.has(r.id));
      return before - rows.length;
    },
    async deleteUnseenBefore(channelId, cutoff) {
      const before = rows.length;
      rows = rows.filter((r) => r.channelId !== channelId || r.lastSeenAt >= cutoff);
      return before - rows.length;
    },
    async addRuleHits(batch) {
      ruleHits.push(...batch);
      return batch.length;
    },
  };
  return {
    aggregates,
    table,
    dropped,
    finished,
    ruleHits,
    rows: () => rows,
    deps: { channelIds: async () => [A, B], aggregates, table, now: () => NOW },
  };
}

const path = (p: string, hits: number, firstAt = at(-60_000), lastAt = at(-1_000)): NotFoundAggregate => ({ path: p, hits, firstAt, lastAt });
const stored = (channelId: string, p: string, hits: number, lastSeenAt: Date, id = `s-${p}`): StoredPath => ({
  id,
  channelId,
  path: p,
  truncated: false,
  hits,
  firstSeenAt: new Date(lastSeenAt.getTime() - DAY),
  lastSeenAt,
});

describe('the telemetry task (213 T095)', () => {
  it('runs every five minutes, beside the daily tasks', () => {
    expect(MAINTENANCE_TELEMETRY_JOB).toBe('telemetry');
    expect(MAINTENANCE_TELEMETRY_PATTERN).toBe('*/5 * * * *');
    expect(MAINTENANCE_DAILY_TASKS).toContain('not_found_retention');
  });

  it('adds each rule\'s hits to its counter, with the last hit', async () => {
    const h = harness({
      hits: [
        { ruleId: RULE_1, count: 120, lastAt: at(-5_000) },
        { ruleId: RULE_2, count: 1, lastAt: at(-1_000) },
      ],
    });
    const result = await persistTelemetry(h.deps);
    expect(h.ruleHits).toEqual([
      { ruleId: RULE_1, count: 120, lastAt: at(-5_000) },
      { ruleId: RULE_2, count: 1, lastAt: at(-1_000) },
    ]);
    expect(result.rules).toBe(2);
    expect(h.finished).toContain('hits');
  });

  it('writes the counters with a raw update that leaves version and updated_at alone (review 6)', () => {
    const statement = RULE_HITS_STATEMENT.replace(/\s+/g, ' ');
    expect(statement).toMatch(/^update "url_redirect_rules"/);
    // Saturated at the stored ceiling, so a counter at it stays there and the run completes.
    expect(statement).toContain(`"hit_count" = least(r."hit_count" + v.n, ${URL_REDIRECT_TELEMETRY_STORED_MAX})`);
    expect(statement).toContain('greatest(r."last_hit_at", v.t)');
    expect(statement).not.toMatch(/version|updated_at/);
  });

  it('moves the not-found counts into the log: new paths inserted, known ones added to', async () => {
    const h = harness({
      notFound: { [A]: [path('/old-x', 40, at(-120_000), at(-2_000)), path('/old-y', 2)] },
      stored: [stored(A, '/old-x', 10, at(-DAY))],
    });
    await persistTelemetry(h.deps);
    const byPath = new Map(h.rows().map((r) => [r.path, r]));
    expect(byPath.get('/old-x')).toMatchObject({ hits: 50, lastSeenAt: at(-2_000) });
    expect(byPath.get('/old-y')).toMatchObject({ channelId: A, hits: 2, truncated: false });
    expect(h.finished).toContain(A);
    expect(h.dropped.get(A) ?? 0).toBe(0);
  });

  it('cuts a path longer than 512 characters there and marks it truncated', async () => {
    const long = `/${'a'.repeat(700)}`;
    const h = harness({ notFound: { [A]: [path(long, 3), path(`${long}b`, 1)] } });
    await persistTelemetry(h.deps);
    expect(h.rows()).toHaveLength(1);
    expect(h.rows()[0]).toMatchObject({ path: long.slice(0, URL_REDIRECT_NOT_FOUND_PATH_MAX), truncated: true, hits: 4 });
  });

  it('caps the hits of paths merged at the 512-character cut at the stored ceiling', async () => {
    const long = `/${'a'.repeat(700)}`;
    const h = harness({ notFound: { [A]: [path(long, URL_REDIRECT_TELEMETRY_STORED_MAX), path(`${long}b`, URL_REDIRECT_TELEMETRY_STORED_MAX)] } });
    await persistTelemetry(h.deps);
    expect(h.rows()[0]).toMatchObject({ truncated: true, hits: URL_REDIRECT_TELEMETRY_STORED_MAX });
  });

  it('accepts at most 2 000 new paths per channel per window, the most requested first; the rest are counted as dropped', async () => {
    const fresh = Array.from({ length: URL_REDIRECT_NOT_FOUND_NEW_PER_WINDOW + 30 }, (_, i) => path(`/new-${String(i).padStart(5, '0')}`, i < 10 ? 9 : 1));
    const h = harness({ notFound: { [A]: [...fresh, path('/known', 4)] }, stored: [stored(A, '/known', 1, at(-DAY))] });
    const result = await persistTelemetry(h.deps);
    const kept = h.rows().filter((r) => r.channelId === A);
    expect(kept).toHaveLength(URL_REDIRECT_NOT_FOUND_NEW_PER_WINDOW + 1);
    // A known path is never a new one, and the paths requested most are kept.
    expect(kept.find((r) => r.path === '/known')?.hits).toBe(5);
    for (let i = 0; i < 10; i += 1) expect(kept.some((r) => r.path === `/new-${String(i).padStart(5, '0')}`)).toBe(true);
    expect(h.dropped.get(A)).toBe(30);
    expect(result.dropped).toBe(30);
  });

  it('trims a channel to 20 000 paths through selectEvictions, leaving the other channel alone', async () => {
    const old = Array.from({ length: URL_REDIRECT_NOT_FOUND_PER_CHANNEL }, (_, i) => stored(A, `/real-${i}`, 3, at(-7 * DAY + i), `r-${i}`));
    const h = harness({
      stored: [...old, stored(B, '/other', 1, at(-30 * DAY))],
      notFound: { [A]: Array.from({ length: 50 }, (_, i) => path(`/junk-${i}`, 1)) },
    });
    const result = await persistTelemetry(h.deps);
    const onA = h.rows().filter((r) => r.channelId === A);
    expect(onA).toHaveLength(URL_REDIRECT_NOT_FOUND_PER_CHANNEL);
    // The fifty one-off paths go, every path requested more than once stays.
    expect(onA.every((r) => r.path.startsWith('/real-'))).toBe(true);
    expect(h.rows().some((r) => r.channelId === B)).toBe(true);
    expect(result.evicted).toBe(50);
  });

  it('keeps a channel\'s aggregates for the next run when persisting them fails', async () => {
    const h = harness({ notFound: { [A]: [path('/x', 1)] } });
    const failing = { ...h.deps, table: { ...h.table, upsert: async () => Promise.reject(new Error('down')) } };
    await expect(persistTelemetry(failing)).rejects.toThrow(/down/);
    expect(h.finished).not.toContain(A);
  });

  it('deletes the paths unseen for the retention period, 90 days by default', async () => {
    expect(NOT_FOUND_RETENTION_DEFAULT_DAYS).toBe(90);
    const h = harness({
      stored: [
        stored(A, '/stale', 9, at(-91 * DAY)),
        stored(A, '/recent', 1, at(-89 * DAY)),
        stored(B, '/stale-b', 9, at(-31 * DAY)),
        stored(B, '/recent-b', 9, at(-29 * DAY)),
      ],
    });
    const removed = await expireNotFoundPaths({
      channelIds: h.deps.channelIds,
      table: h.table,
      retentionDays: async (channelId) => (channelId === B ? 30 : null),
      now: () => NOW,
    });
    expect(removed).toBe(2);
    expect(h.rows().map((r) => r.path).sort()).toEqual(['/recent', '/recent-b']);
  });
});

describe('no visitor data in the not-found log (213 T095, FR-033)', () => {
  const VISITOR = /\b(ip|ip_address|remote_addr|address|user_agent|useragent|referr?er|cookie|session|customer|account|visitor)\b/i;

  it('the table has only the path, its counts and its markers', () => {
    const migration = readFileSync(fileURLToPath(new URL('../../migrations/20261217T160245_url_redirects_init.ts', import.meta.url)), 'utf8');
    const table = /create table "url_redirect_not_found_paths" \(([\s\S]*?)\n\s*\);/.exec(migration)?.[1] ?? '';
    const columns = [...table.matchAll(/^\s*"([a-z_]+)" /gm)].map((m) => m[1]);
    expect(columns).toEqual(['id', 'sales_channel_id', 'path', 'truncated', 'hits', 'first_seen_at', 'last_seen_at', 'dismissed_at', 'resolved_rule_id']);
    for (const column of columns) expect(column).not.toMatch(VISITOR);
  });

  it('the entity has no property about a visitor', () => {
    const entity = readFileSync(fileURLToPath(new URL('../entities/url-redirect-not-found-path.entity.ts', import.meta.url)), 'utf8');
    const properties = [...entity.matchAll(/^\s{2}([a-zA-Z]+)[!?]?:/gm)].map((m) => m[1] ?? '');
    expect(properties.sort()).toEqual(['dismissedAt', 'firstSeenAt', 'hits', 'id', 'lastSeenAt', 'path', 'resolvedRuleId', 'salesChannelId', 'truncated']);
  });
});
