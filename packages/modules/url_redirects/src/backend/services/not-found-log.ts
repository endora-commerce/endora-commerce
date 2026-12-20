import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  URL_REDIRECT_TELEMETRY_STORED_MAX,
  type UrlRedirectNotFoundEntry,
  type UrlRedirectNotFoundListResponse,
  type UrlRedirectNotFoundQuery,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { makeDismissNotFoundCommand } from '../commands/not-found.commands.js';
import type { UrlRedirectNotFoundPath } from '../entities/url-redirect-not-found-path.entity.js';
import type { EvictionCandidate } from './not-found-eviction.js';

/**
 * `url_redirect_not_found_paths` (`specs/213-url-redirects/data-model.md` §4) as the maintenance
 * task writes it and the not-found log screen reads it (`contracts/admin-api.md` §3).
 *
 * The task's writes are **telemetry, not Commands** (research R-15; plan § Complexity Tracking):
 * counters flushed every five minutes, recording no operator decision, so an audit entry per flush
 * would say nothing. The operator's own writes on an entry — dismissing it, resolving it by a rule —
 * are Commands (`commands/not-found.commands.ts`, `makeCreateRuleCommand`).
 */

/**
 * The rules' hit counters, one statement per batch, on the connection and never through the entity
 * manager: `version` and `updated_at` do not move, so an operator's edit or an import's undo never
 * meets a version conflict a flush caused (data-model.md §1, review 6). The counter saturates at
 * `URL_REDIRECT_TELEMETRY_STORED_MAX`, so a rule at it stays there and the run completes.
 */
export const RULE_HITS_STATEMENT = `update "url_redirect_rules" r
   set "hit_count" = least(r."hit_count" + v.n, ${URL_REDIRECT_TELEMETRY_STORED_MAX}),
       "last_hit_at" = greatest(r."last_hit_at", v.t)
  from (select unnest(array[?]::uuid[]) as id, unnest(array[?]::bigint[]) as n, unnest(array[?]::timestamptz[]) as t) v
 where r."id" = v.id`;

export interface RuleHitRow {
  readonly ruleId: string;
  readonly count: number;
  readonly lastAt: Date;
}

export interface NotFoundUpsertRow {
  readonly path: string;
  readonly truncated: boolean;
  readonly hits: number;
  readonly firstSeenAt: Date;
  readonly lastSeenAt: Date;
}

/** What the maintenance task reads and writes. */
export interface NotFoundTable {
  existingPaths(channelId: string, paths: readonly string[]): Promise<Set<string>>;
  upsert(channelId: string, rows: readonly NotFoundUpsertRow[]): Promise<void>;
  count(channelId: string): Promise<number>;
  evictionCandidates(channelId: string): Promise<EvictionCandidate[]>;
  deleteIds(ids: readonly string[]): Promise<number>;
  deleteUnseenBefore(channelId: string, cutoff: Date): Promise<number>;
  addRuleHits(rows: readonly RuleHitRow[]): Promise<number>;
}

/** Rows per statement. */
const CHUNK = 1_000;

function chunks<T>(items: readonly T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function affected(result: unknown): number {
  const value = (result as { affectedRows?: unknown } | null)?.affectedRows;
  return typeof value === 'number' ? value : 0;
}

/**
 * The table through raw statements on a fresh entity manager — the task's writes are counters,
 * written outside the entity manager on purpose. command-coverage-ignore: telemetry, not a domain
 * write (`specs/213-url-redirects/` research R-15, plan § Complexity Tracking).
 */
export function createNotFoundTable(emFactory: () => EntityManager): NotFoundTable {
  const execute = <T = unknown>(sql: string, params: unknown[] = [], mode?: 'run'): Promise<T> =>
    (mode === undefined
      ? emFactory().getConnection().execute(sql, params)
      : emFactory().getConnection().execute(sql, params, 'run')) as Promise<T>;
  return {
    async existingPaths(channelId, paths) {
      const out = new Set<string>();
      for (const part of chunks(paths)) {
        const rows = (await execute<Array<{ path: string }>>(
          `select "path" from "url_redirect_not_found_paths" where "sales_channel_id" = ? and "path" = any(array[?]::text[])`,
          [channelId, part],
        )) as Array<{ path: string }>;
        for (const row of rows) out.add(row.path);
      }
      return out;
    },
    async upsert(channelId, rows) {
      for (const part of chunks(rows)) {
        await execute(
          `insert into "url_redirect_not_found_paths" ("id", "sales_channel_id", "path", "truncated", "hits", "first_seen_at", "last_seen_at")
           select gen_random_uuid(), ?, v.path, v.truncated, least(v.hits, ${URL_REDIRECT_TELEMETRY_STORED_MAX}), v.first_seen_at, v.last_seen_at
             from unnest(array[?]::text[], array[?]::boolean[], array[?]::bigint[], array[?]::timestamptz[], array[?]::timestamptz[])
                  as v(path, truncated, hits, first_seen_at, last_seen_at)
           on conflict ("sales_channel_id", "path") do update
              set "hits" = least("url_redirect_not_found_paths"."hits" + excluded."hits", ${URL_REDIRECT_TELEMETRY_STORED_MAX}),
                  "truncated" = "url_redirect_not_found_paths"."truncated" or excluded."truncated",
                  "first_seen_at" = least("url_redirect_not_found_paths"."first_seen_at", excluded."first_seen_at"),
                  "last_seen_at" = greatest("url_redirect_not_found_paths"."last_seen_at", excluded."last_seen_at")`,
          [
            channelId,
            part.map((r) => r.path),
            part.map((r) => r.truncated),
            part.map((r) => r.hits),
            part.map((r) => r.firstSeenAt.toISOString()),
            part.map((r) => r.lastSeenAt.toISOString()),
          ],
          'run',
        );
      }
    },
    async count(channelId) {
      const [row] = (await execute<Array<{ n: string }>>(
        `select count(*)::text as n from "url_redirect_not_found_paths" where "sales_channel_id" = ?`,
        [channelId],
      )) as Array<{ n: string }>;
      return Number(row?.n ?? 0);
    },
    async evictionCandidates(channelId) {
      const rows = (await execute<Array<{ id: string; path: string; hits: string; last_seen_at: Date | string }>>(
        `select "id", "path", "hits"::text as "hits", "last_seen_at" from "url_redirect_not_found_paths" where "sales_channel_id" = ?`,
        [channelId],
      )) as Array<{ id: string; path: string; hits: string; last_seen_at: Date | string }>;
      return rows.map((row) => ({ id: row.id, path: row.path, hits: Number(row.hits), lastSeenAt: new Date(row.last_seen_at) }));
    },
    async deleteIds(ids) {
      let total = 0;
      for (const part of chunks(ids)) {
        total += affected(await execute(`delete from "url_redirect_not_found_paths" where "id" = any(array[?]::uuid[])`, [part], 'run'));
      }
      return total;
    },
    async deleteUnseenBefore(channelId, cutoff) {
      return affected(
        await execute(
          `delete from "url_redirect_not_found_paths" where "sales_channel_id" = ? and "last_seen_at" < ?`,
          [channelId, cutoff.toISOString()],
          'run',
        ),
      );
    },
    async addRuleHits(rows) {
      let total = 0;
      for (const part of chunks(rows)) {
        total += affected(
          await execute(
            RULE_HITS_STATEMENT,
            [part.map((r) => r.ruleId), part.map((r) => r.count), part.map((r) => r.lastAt.toISOString())],
            'run',
          ),
        );
      }
      return total;
    },
  };
}

interface EntryRow {
  id: string;
  sales_channel_id: string;
  path: string;
  truncated: boolean;
  hits: string;
  first_seen_at: Date | string;
  last_seen_at: Date | string;
  dismissed_at: Date | string | null;
  resolved_rule_id: string | null;
}

const iso = (value: Date | string): string => new Date(value).toISOString();

export function notFoundEntryOf(row: EntryRow): UrlRedirectNotFoundEntry {
  return {
    id: row.id,
    salesChannelId: row.sales_channel_id,
    path: row.path,
    truncated: row.truncated,
    hits: Number(row.hits),
    firstSeenAt: iso(row.first_seen_at),
    lastSeenAt: iso(row.last_seen_at),
    dismissedAt: row.dismissed_at === null ? null : iso(row.dismissed_at),
    resolvedRuleId: row.resolved_rule_id,
  };
}

const COLUMNS = `"id", "sales_channel_id", "path", "truncated", "hits"::text as "hits", "first_seen_at", "last_seen_at", "dismissed_at", "resolved_rule_id"`;

/** A list position: the sort value and the id of the last row of a page. */
interface ListCursor {
  readonly v: string;
  readonly id: string;
}

function encode(cursor: ListCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decode(raw: string): ListCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<ListCursor>;
    if (typeof parsed.v === 'string' && typeof parsed.id === 'string' && /^[0-9a-f-]{36}$/i.test(parsed.id)) return { v: parsed.v, id: parsed.id };
  } catch {
    // Refused below.
  }
  throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'The cursor is not valid.', { field: 'cursor' });
}

/**
 * `GET /not-found` (admin-api.md §3): a channel's open entries — neither dismissed nor resolved by
 * a rule, unless `includeDismissed` — most requested first (or most recently seen), with the new
 * paths the channel dropped in the last 24 hours.
 */
export async function listNotFound(
  em: EntityManager,
  query: UrlRedirectNotFoundQuery,
  droppedLastDay: number,
): Promise<UrlRedirectNotFoundListResponse> {
  const where: string[] = ['"sales_channel_id" = ?'];
  const params: unknown[] = [query.channelId];
  if (!query.includeDismissed) where.push('"dismissed_at" is null', '"resolved_rule_id" is null');
  if (query.q !== undefined) {
    where.push(`"path" ilike ? escape '\\'`);
    params.push(`%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  }
  const column = query.sort === 'hits' ? '"hits"' : '"last_seen_at"';
  if (query.cursor !== undefined) {
    const cursor = decode(query.cursor);
    where.push(query.sort === 'hits' ? `("hits", "id") < (?::bigint, ?::uuid)` : `("last_seen_at", "id") < (?::timestamptz, ?::uuid)`);
    params.push(cursor.v, cursor.id);
  }
  params.push(query.limit + 1);
  const rows = (await em
    .getConnection()
    .execute<EntryRow[]>(
      `select ${COLUMNS} from "url_redirect_not_found_paths" where ${where.join(' and ')} order by ${column} desc, "id" desc limit ?`,
      params,
    )) as EntryRow[];
  const page = rows.slice(0, query.limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > query.limit && last !== undefined
      ? encode({ v: query.sort === 'hits' ? String(last.hits) : iso(last.last_seen_at), id: last.id })
      : null;
  return { data: page.map(notFoundEntryOf), nextCursor, droppedLastDay };
}

export interface NotFoundLogServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly droppedLastDay: (channelId: string, now: Date) => Promise<number>;
}

/** The not-found log screen's reads and its one write (admin-api.md §3). */
export class NotFoundLogService {
  constructor(private readonly deps: NotFoundLogServiceDeps) {}

  async list(query: UrlRedirectNotFoundQuery): Promise<UrlRedirectNotFoundListResponse> {
    return listNotFound(this.deps.emFactory(), query, await this.deps.droppedLastDay(query.channelId, new Date()));
  }

  /** `url_redirect.not_found.dismiss`, one Command. */
  async dismiss(id: string): Promise<UrlRedirectNotFoundEntry> {
    const entry: UrlRedirectNotFoundPath = await this.deps.commandBus.run(makeDismissNotFoundCommand({ id }));
    return {
      id: entry.id,
      salesChannelId: entry.salesChannelId,
      path: entry.path,
      truncated: entry.truncated,
      hits: Number(entry.hits),
      firstSeenAt: entry.firstSeenAt.toISOString(),
      lastSeenAt: entry.lastSeenAt.toISOString(),
      dismissedAt: entry.dismissedAt === null || entry.dismissedAt === undefined ? null : entry.dismissedAt.toISOString(),
      resolvedRuleId: entry.resolvedRuleId ?? null,
    };
  }
}
