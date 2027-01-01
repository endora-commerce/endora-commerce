import { createHash } from 'node:crypto';
import {
  URL_REDIRECT_NOT_FOUND_DIRECT_PER_IP,
  URL_REDIRECT_NOT_FOUND_DIRECT_PER_WINDOW,
  URL_REDIRECT_NOT_FOUND_NEW_PER_WINDOW,
  URL_REDIRECT_TELEMETRY_COUNT_MAX,
  URL_REDIRECT_TELEMETRY_STORED_MAX,
  URL_REDIRECT_TELEMETRY_WINDOW_MS,
  channelUrlLanguageAliases,
  channelUrlLanguages,
  joinSegments,
  normalizeRequestPath,
  notFoundPathAdmissible,
  type CompiledRedirectMap,
  type UrlRedirectTelemetryBody,
} from '@endora-commerce/contracts';
import { URL_REDIRECT_HITS_KEY } from './resolve.service.js';
import type { RuleValidatorChannel } from './rule-validator.js';

/**
 * The storefront's telemetry (`specs/213-url-redirects/contracts/storefront-map.md` §5, research
 * R-10; ruling OQ-4; review 4, 5): what `POST /api/v1/storefront/url-redirects/telemetry` writes,
 * and what the maintenance task reads back every five minutes.
 *
 * **Cheap on the write path.** A flush is a handful of Redis round trips whatever its size: one read
 * of which paths this window already holds, one reservation against the quotas, one batch of
 * writes. Nothing touches Postgres; the maintenance task does, once per window.
 *
 * **Nothing about the caller is stored.** The quota a direct caller spends is kept under a hash of
 * its address, in a key that expires with the window; no address, user agent, referrer or session
 * reaches any key or value (FR-033).
 *
 * Redis keys (data-model.md §6), each derived and disposable — losing them loses at most one window:
 *
 * - `url_redirects:nf:<channelId>` — sorted set, path → hits since the last persistence;
 * - `url_redirects:nf-seen:<channelId>` — hash, path → first seen (ms);
 * - `url_redirects:nf-last:<channelId>` — sorted set, path → last seen (ms), kept at its greatest;
 * - `url_redirects:nf-quota:<channelId>:<window>` — hash, `trusted`, `direct`, `ip:<hash>` → new
 *   paths accepted in that window;
 * - `url_redirects:nf-dropped:<channelId>` — hash, hour → new paths dropped, for the log screen;
 * - `url_redirects:hits` — hash, rule id → hits and `<ruleId>:last` → last hit (ms), shared with the
 *   lazy resolve's counter.
 *
 * **Counts are capped.** The route is open, so a count is bounded wherever it is summed: each rule's
 * and each path's total per flush, and a flush's dropped count, at `URL_REDIRECT_TELEMETRY_COUNT_MAX`;
 * the Redis counters add only up to `URL_REDIRECT_TELEMETRY_STORED_MAX`, and what the persistence reads
 * back is clamped there, so no counter grows past what Redis and Postgres can add to.
 */

/** One rule's hits since the last persistence. */
export interface RuleHitAggregate {
  readonly ruleId: string;
  readonly count: number;
  readonly lastAt: Date;
}

/** One path's not-found answers since the last persistence. */
export interface NotFoundAggregate {
  readonly path: string;
  readonly hits: number;
  readonly firstAt: Date;
  readonly lastAt: Date;
}

/** What one persistence takes; `done` deletes it, so a failed run leaves it for the next. */
export interface TakenAggregates<T> {
  readonly entries: readonly T[];
  done(): Promise<void>;
}

/** The aggregates as the maintenance task reads them. */
export interface TelemetryAggregates {
  takeHits(): Promise<TakenAggregates<RuleHitAggregate>>;
  takeNotFound(channelId: string): Promise<TakenAggregates<NotFoundAggregate>>;
  addDropped(channelId: string, count: number, at: Date): Promise<void>;
}

/** Who sent a flush: the storefront through a trusted proxy hop, or anyone else, by address. */
export type TelemetryCaller = { readonly kind: 'trusted' } | { readonly kind: 'direct'; readonly address: string };

/** One path a flush adds, already normalised and admitted. */
export interface NotFoundReport {
  readonly path: string;
  readonly count: number;
  readonly firstAt: number;
  readonly lastAt: number;
}

/** The Redis commands the store uses, as ioredis declares them. */
export interface TelemetryRedis {
  eval(script: string, numberOfKeys: number, ...keysAndArguments: (string | number)[]): Promise<unknown>;
  hmget(key: string, ...fields: string[]): Promise<(string | null)[]>;
  hgetall(key: string): Promise<Record<string, string>>;
  zrange(key: string, start: number, stop: number, withScores: 'WITHSCORES'): Promise<string[]>;
  hincrby(key: string, field: string, by: number): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  del(...keys: string[]): Promise<number>;
}

const PREFIX = 'url_redirects:';
const nfKey = (channelId: string) => `${PREFIX}nf:${channelId}`;
const seenKey = (channelId: string) => `${PREFIX}nf-seen:${channelId}`;
const lastKey = (channelId: string) => `${PREFIX}nf-last:${channelId}`;
const quotaKey = (channelId: string, window: number) => `${PREFIX}nf-quota:${channelId}:${window}`;
const droppedKey = (channelId: string) => `${PREFIX}nf-dropped:${channelId}`;
const FLUSHING = ':flushing';
const HOUR_MS = 60 * 60_000;

/** Aggregates no persistence picked up within a day are let go: they are counts, not records. */
const AGGREGATE_TTL_S = 24 * 60 * 60;
/** A window's quota outlives the window by one more, then expires. */
const QUOTA_TTL_S = Math.ceil((2 * URL_REDIRECT_TELEMETRY_WINDOW_MS) / 1000);
/** The dropped counts the log screen sums: the last 24 hours, kept a little longer. */
const DROPPED_TTL_S = 25 * 60 * 60;

/**
 * Adds each rule's hits, at most up to the cap, and keeps its greatest last hit: `ARGV` = cap, then
 * ruleId, count, lastAt (ms), … A counter at the cap, or one that is not a number, is left as it is.
 */
const RECORD_HITS_SCRIPT = `
local cap = tonumber(ARGV[1])
for i = 2, #ARGV, 3 do
  local current = tonumber(redis.call('HGET', KEYS[1], ARGV[i]) or '0') or cap
  local add = math.min(tonumber(ARGV[i + 1]), cap - current)
  if add > 0 then redis.call('HINCRBY', KEYS[1], ARGV[i], add) end
  local field = ARGV[i] .. ':last'
  local current = tonumber(redis.call('HGET', KEYS[1], field) or '0')
  if tonumber(ARGV[i + 2]) > current then redis.call('HSET', KEYS[1], field, ARGV[i + 2]) end
end
return 1
`;

/**
 * Reserves `ARGV[1]` new paths against the window's quotas and answers how many were accepted. The
 * reservation is all or part: the excess is given back at once, so the counts never pass a quota.
 * `KEYS[1]` the window's quota hash; `ARGV` = wanted, caller field (`trusted` | `direct`), ip field
 * (or ''), total cap, direct cap, per-address cap, ttl (s).
 */
const RESERVE_SCRIPT = `
local wanted = tonumber(ARGV[1])
local mine = ARGV[2]
local ipField = ARGV[3]
local trusted = tonumber(redis.call('HGET', KEYS[1], 'trusted') or '0')
local direct = tonumber(redis.call('HGET', KEYS[1], 'direct') or '0')
local room = tonumber(ARGV[4]) - trusted - direct
if mine == 'direct' then
  room = math.min(room, tonumber(ARGV[5]) - direct)
  if ipField ~= '' then
    room = math.min(room, tonumber(ARGV[6]) - tonumber(redis.call('HGET', KEYS[1], ipField) or '0'))
  end
end
local accepted = math.max(0, math.min(wanted, room))
if accepted > 0 then
  redis.call('HINCRBY', KEYS[1], mine, accepted)
  if mine == 'direct' and ipField ~= '' then redis.call('HINCRBY', KEYS[1], ipField, accepted) end
end
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[7]))
return accepted
`;

/**
 * Adds a flush's admitted paths to the window's aggregates, each count at most up to the cap. `KEYS` =
 * nf, seen, last; `ARGV` = ttl (s), cap, then path, count, firstAt, lastAt, … — the greatest last seen
 * and the first first seen kept.
 */
const ADD_PATHS_SCRIPT = `
local ttl = tonumber(ARGV[1])
local cap = tonumber(ARGV[2])
for i = 3, #ARGV, 4 do
  local path = ARGV[i]
  local current = tonumber(redis.call('ZSCORE', KEYS[1], path) or '0') or cap
  local add = math.min(tonumber(ARGV[i + 1]), cap - current)
  if add > 0 then redis.call('ZINCRBY', KEYS[1], add, path) end
  local first = tonumber(redis.call('HGET', KEYS[2], path) or '0')
  if first == 0 or tonumber(ARGV[i + 2]) < first then redis.call('HSET', KEYS[2], path, ARGV[i + 2]) end
  local last = tonumber(redis.call('ZSCORE', KEYS[3], path) or '0')
  if tonumber(ARGV[i + 3]) > last then redis.call('ZADD', KEYS[3], ARGV[i + 3], path) end
end
for k = 1, 3 do redis.call('EXPIRE', KEYS[k], ttl) end
return 1
`;

/**
 * Moves the live keys aside for one persistence, unless an earlier one left its copy behind — then
 * that copy is read again and the live keys keep counting. Answers 1 when there is a copy to read.
 * `KEYS` = live keys, then their copies, in the same order.
 */
const TAKE_SCRIPT = `
local n = #KEYS / 2
if redis.call('EXISTS', KEYS[n + 1]) == 1 then return 1 end
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
for i = 1, n do
  if redis.call('EXISTS', KEYS[i]) == 1 then redis.call('RENAME', KEYS[i], KEYS[n + i]) end
end
return 1
`;

/** The hash of an address the per-address quota is kept under: the address itself is never written. */
function addressField(address: string): string {
  return `ip:${createHash('sha256').update(`url_redirects:nf:${address}`).digest('hex').slice(0, 32)}`;
}

function windowOf(now: number): number {
  return Math.floor(now / URL_REDIRECT_TELEMETRY_WINDOW_MS);
}

function pairs(flat: readonly string[]): Array<[string, number]> {
  const out: Array<[string, number]> = [];
  for (let i = 0; i + 1 < flat.length; i += 2) out.push([flat[i] as string, Number(flat[i + 1])]);
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class RedisTelemetryStore implements TelemetryAggregates {
  constructor(private readonly redis: TelemetryRedis) {}

  async recordHits(hits: readonly { ruleId: string; count: number; lastAt: number }[]): Promise<void> {
    if (hits.length === 0) return;
    const args = hits.flatMap((hit) => [hit.ruleId, String(hit.count), String(hit.lastAt)]);
    await this.redis.eval(RECORD_HITS_SCRIPT, 1, URL_REDIRECT_HITS_KEY, String(URL_REDIRECT_TELEMETRY_STORED_MAX), ...args);
  }

  /**
   * Adds `reports` to the channel's window: a path the window already holds is counted, a new one
   * only as far as the caller's quotas reach — the most requested first. Answers how many new paths
   * were dropped.
   */
  async addNotFound(channelId: string, caller: TelemetryCaller, reports: readonly NotFoundReport[], now: number): Promise<number> {
    if (reports.length === 0) return 0;
    const held = await this.redis.hmget(seenKey(channelId), ...reports.map((r) => r.path));
    const known = reports.filter((_, i) => held[i] !== null);
    const fresh = reports.filter((_, i) => held[i] === null).sort((a, b) => b.count - a.count || (a.path < b.path ? -1 : 1));
    let accepted = 0;
    if (fresh.length > 0) {
      const ip = caller.kind === 'direct' ? addressField(caller.address) : '';
      accepted = Number(
        await this.redis.eval(
          RESERVE_SCRIPT,
          1,
          quotaKey(channelId, windowOf(now)),
          String(fresh.length),
          caller.kind,
          ip,
          String(URL_REDIRECT_NOT_FOUND_NEW_PER_WINDOW),
          String(URL_REDIRECT_NOT_FOUND_DIRECT_PER_WINDOW),
          String(URL_REDIRECT_NOT_FOUND_DIRECT_PER_IP),
          String(QUOTA_TTL_S),
        ),
      );
    }
    const kept = [...known, ...fresh.slice(0, accepted)];
    if (kept.length > 0) {
      const args = kept.flatMap((r) => [r.path, String(r.count), String(r.firstAt), String(r.lastAt)]);
      await this.redis.eval(
        ADD_PATHS_SCRIPT,
        3,
        nfKey(channelId),
        seenKey(channelId),
        lastKey(channelId),
        String(AGGREGATE_TTL_S),
        String(URL_REDIRECT_TELEMETRY_STORED_MAX),
        ...args,
      );
    }
    return fresh.length - accepted;
  }

  async addDropped(channelId: string, count: number, at: Date): Promise<void> {
    if (count <= 0) return;
    await this.redis.hincrby(droppedKey(channelId), String(Math.floor(at.getTime() / HOUR_MS)), count);
    await this.redis.expire(droppedKey(channelId), DROPPED_TTL_S);
  }

  /** New paths dropped on the channel in the last 24 hours. */
  async droppedLastDay(channelId: string, now: Date): Promise<number> {
    const since = Math.floor(now.getTime() / HOUR_MS) - 23;
    let total = 0;
    for (const [hour, count] of Object.entries(await this.redis.hgetall(droppedKey(channelId)))) {
      if (Number(hour) >= since) total += Number(count);
    }
    return total;
  }

  async takeHits(): Promise<TakenAggregates<RuleHitAggregate>> {
    const copy = `${URL_REDIRECT_HITS_KEY}${FLUSHING}`;
    const taken = Number(await this.redis.eval(TAKE_SCRIPT, 2, URL_REDIRECT_HITS_KEY, copy));
    if (taken !== 1) return { entries: [], done: async () => undefined };
    const raw = await this.redis.hgetall(copy);
    const entries: RuleHitAggregate[] = [];
    for (const [field, value] of Object.entries(raw)) {
      if (field.endsWith(':last') || !UUID.test(field)) continue;
      // A count past the cap, or past what a double holds exactly, is clamped to the cap.
      const count = Math.min(Math.floor(Number(value)), URL_REDIRECT_TELEMETRY_STORED_MAX);
      if (!(count > 0)) continue;
      const last = Number(raw[`${field}:last`]);
      entries.push({ ruleId: field, count, lastAt: new Date(Number.isFinite(last) && last > 0 ? last : Date.now()) });
    }
    return { entries, done: async () => void (await this.redis.del(copy)) };
  }

  async takeNotFound(channelId: string): Promise<TakenAggregates<NotFoundAggregate>> {
    const live = [nfKey(channelId), seenKey(channelId), lastKey(channelId)];
    const copies = live.map((key) => `${key}${FLUSHING}`);
    const taken = Number(await this.redis.eval(TAKE_SCRIPT, 6, ...live, ...copies));
    if (taken !== 1) return { entries: [], done: async () => undefined };
    const [hitsCopy, seenCopy, lastCopy] = copies as [string, string, string];
    const hits = pairs(await this.redis.zrange(hitsCopy, 0, -1, 'WITHSCORES'));
    const firsts = await this.redis.hgetall(seenCopy);
    const lasts = new Map(pairs(await this.redis.zrange(lastCopy, 0, -1, 'WITHSCORES')));
    const entries = hits
      .filter(([, count]) => count > 0)
      .map(([path, count]): NotFoundAggregate => {
        const last = lasts.get(path) ?? Date.now();
        const first = Number(firsts[path] ?? last);
        return { path, hits: Math.min(Math.round(count), URL_REDIRECT_TELEMETRY_STORED_MAX), firstAt: new Date(Math.min(first, last)), lastAt: new Date(last) };
      });
    return { entries, done: async () => void (await this.redis.del(...copies)) };
  }
}

/** A channel as the ingest reads it. */
export type TelemetryChannel = RuleValidatorChannel;

export interface TelemetryServiceDeps {
  readonly store: Pick<RedisTelemetryStore, 'recordHits' | 'addNotFound' | 'addDropped'>;
  /** The channel's public map — rule ids outside it are ignored, and `notFoundLog` says whether to log. */
  readonly publicMap: (channelId: string) => Promise<CompiledRedirectMap>;
  readonly channels: () => Promise<readonly TelemetryChannel[]>;
  /** The deployment's reserved storefront segments (`cms.reserved_slug_segments`). */
  readonly reservedSegments: () => Promise<readonly string[]>;
  readonly now?: () => number;
}

/** How far back a reported time is believed; older is clamped, as is a time in the future. */
const REPORT_HORIZON_MS = 2 * URL_REDIRECT_TELEMETRY_WINDOW_MS;

/**
 * One flush, for the request's channel: hits on the channel's public rules, and the not-found paths
 * the backend admits again — normalised, query dropped, and through `notFoundPathAdmissible` on the
 * logical path (review 4). Nothing is logged where the channel's map says the log is off.
 */
export class TelemetryService {
  constructor(private readonly deps: TelemetryServiceDeps) {}

  async ingest(channelId: string, caller: TelemetryCaller, body: UrlRedirectTelemetryBody): Promise<void> {
    const now = (this.deps.now ?? Date.now)();
    const clamp = (iso: string): number => Math.min(now, Math.max(now - REPORT_HORIZON_MS, Date.parse(iso)));
    const map = await this.deps.publicMap(channelId);

    if (body.hits.length > 0) {
      const ids = new Set(map.rules.id);
      const hits = new Map<string, { ruleId: string; count: number; lastAt: number }>();
      for (const hit of body.hits) {
        if (!ids.has(hit.ruleId)) continue;
        const current = hits.get(hit.ruleId);
        const lastAt = clamp(hit.lastAt);
        const count = Math.min((current?.count ?? 0) + hit.count, URL_REDIRECT_TELEMETRY_COUNT_MAX);
        hits.set(hit.ruleId, { ruleId: hit.ruleId, count, lastAt: Math.max(current?.lastAt ?? 0, lastAt) });
      }
      await this.deps.store.recordHits([...hits.values()]);
    }

    if (!map.notFoundLog) return;
    const reports = await this.admitted(channelId, body.notFound, clamp);
    const dropped = await this.deps.store.addNotFound(channelId, caller, reports, now);
    await this.deps.store.addDropped(channelId, Math.min(dropped + (body.dropped ?? 0), URL_REDIRECT_TELEMETRY_COUNT_MAX), new Date(now));
  }

  private async admitted(
    channelId: string,
    entries: UrlRedirectTelemetryBody['notFound'],
    clamp: (iso: string) => number,
  ): Promise<NotFoundReport[]> {
    if (entries.length === 0) return [];
    const channel = (await this.deps.channels()).find((c) => c.id === channelId);
    const languagePrefixes =
      channel === undefined
        ? []
        : [...channelUrlLanguages(channel).map((l) => l.prefix), ...channelUrlLanguageAliases(channel).map((a) => a.alias)];
    const options = { reservedSegments: await this.deps.reservedSegments(), languagePrefixes };
    const merged = new Map<string, NotFoundReport>();
    for (const entry of entries) {
      const path = (entry.path.split('?')[0] ?? '').split('#')[0] ?? '';
      if (!notFoundPathAdmissible(path, options)) continue;
      const normalized = normalizeRequestPath(path, { caseSensitive: true });
      if (normalized === null) continue;
      const key = joinSegments(normalized.preserved);
      const firstAt = clamp(entry.firstAt);
      const lastAt = Math.max(firstAt, clamp(entry.lastAt));
      const current = merged.get(key);
      merged.set(key, {
        path: key,
        count: Math.min((current?.count ?? 0) + entry.count, URL_REDIRECT_TELEMETRY_COUNT_MAX),
        firstAt: Math.min(current?.firstAt ?? firstAt, firstAt),
        lastAt: Math.max(current?.lastAt ?? lastAt, lastAt),
      });
    }
    return [...merged.values()];
  }
}
