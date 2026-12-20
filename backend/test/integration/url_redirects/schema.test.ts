import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T015 — the seven tables of data-model.md §1–§5a, asserted against
 * the migrated schema: the natural key is unique **through its hash**, the `check` recomputes the
 * hash so a row whose hash disagrees with its columns cannot be written, a 2 048-character source
 * with a 512-character query key inserts (no btree tuple-size failure, review 7), and the
 * table-level checks of §1 hold.
 */

const TABLES = [
  'url_redirect_rules',
  'url_redirect_channel_states',
  'url_redirect_imports',
  'url_redirect_not_found_paths',
  'url_redirect_test_runs',
  'url_redirect_test_results',
  'url_redirect_known_addresses',
  'url_redirect_operations',
];

const CHANNEL = '21300000-0000-4000-8000-00000000c015';

function naturalKeyHash(parts: {
  channelId: string | null;
  languageCode: string | null;
  matchType: string;
  sourcePath: string;
  sourceQueryKey: string;
}): string {
  const text = [parts.channelId ?? '*', parts.languageCode ?? '', parts.matchType, parts.sourcePath, parts.sourceQueryKey].join('\n');
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

interface RuleRow {
  id?: string;
  channelId?: string | null;
  languageCode?: string | null;
  matchType?: string;
  sourcePath?: string;
  sourceQuery?: unknown;
  sourceQueryKey?: string;
  queryHandling?: string;
  statusCode?: number;
  targetKind?: string;
  targetPath?: string | null;
  targetUrl?: string | null;
  targetEntityType?: string | null;
  targetEntityId?: string | null;
  keepRemainder?: boolean;
  origin?: string;
  hash?: string;
}

describe('url_redirects schema (213 T015)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const insertRule = (row: RuleRow): Promise<unknown> => {
    const channelId = row.channelId === undefined ? CHANNEL : row.channelId;
    const languageCode = row.languageCode ?? null;
    const matchType = row.matchType ?? 'exact';
    const sourcePath = row.sourcePath ?? `/old/${randomUUID()}`;
    const sourceQueryKey = row.sourceQueryKey ?? '';
    const targetKind = row.targetKind ?? 'path';
    const hash = row.hash ?? naturalKeyHash({ channelId, languageCode, matchType, sourcePath, sourceQueryKey });
    return h.em().getConnection().execute(
      `insert into "url_redirect_rules"
         ("id", "sales_channel_id", "language_code", "match_type", "source_path", "source_path_folded", "source_query",
          "source_query_key", "source_display", "query_handling", "applies", "status_code",
          "target_kind", "target_path", "target_url", "target_entity_type", "target_entity_id",
          "keep_remainder", "enabled", "origin", "natural_key_hash", "version", "created_at", "updated_at")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'always', ?, ?, ?, ?, ?, ?, ?, true, ?, ?, 1, now(), now())`,
      [
        row.id ?? randomUUID(),
        channelId,
        languageCode,
        matchType,
        sourcePath,
        sourcePath.toLowerCase(),
        row.sourceQuery === undefined ? null : JSON.stringify(row.sourceQuery),
        sourceQueryKey,
        sourcePath,
        row.queryHandling ?? 'ignore',
        row.statusCode ?? 301,
        targetKind,
        row.targetPath === undefined ? (targetKind === 'path' ? '/new' : null) : row.targetPath,
        row.targetUrl ?? null,
        row.targetEntityType ?? null,
        row.targetEntityId ?? null,
        row.keepRemainder ?? false,
        row.origin ?? 'manual',
        hash,
      ],
    );
  };

  it('creates the eight tables of data-model.md §1–§5b', async () => {
    const rows = (await h.em().getConnection().execute(
      `select table_name from information_schema.tables where table_schema = current_schema() and table_name like 'url_redirect%'`,
    )) as Array<{ table_name: string }>;
    expect(rows.map((r) => r.table_name).sort()).toEqual([...TABLES].sort());
  });

  it('accepts a well-formed rule and refuses a second row with the same natural key', async () => {
    const sourcePath = `/taken/${randomUUID()}`;
    await insertRule({ sourcePath });
    await expect(insertRule({ sourcePath })).rejects.toThrow(/natural_key_hash|unique/i);
    // The same source on all channels is another key.
    await insertRule({ sourcePath, channelId: null });
  });

  it('keeps the source with its case, so /Foo and /foo are two natural keys (owner ruling OD-2)', async () => {
    const base = `/case-${randomUUID().slice(0, 8)}`;
    await insertRule({ sourcePath: `${base}/Foo` });
    await expect(insertRule({ sourcePath: `${base}/foo` })).resolves.toBeDefined();
    const rows = (await h.em().getConnection().execute(
      `select "source_path", "source_path_folded" from "url_redirect_rules" where "source_path_folded" = ? order by "source_path"`,
      [`${base}/foo`],
    )) as Array<{ source_path: string; source_path_folded: string }>;
    expect(rows.map((r) => r.source_path)).toEqual([`${base}/Foo`, `${base}/foo`]);
  });

  it('refuses a row whose hash disagrees with its columns', async () => {
    await expect(insertRule({ hash: 'a'.repeat(64) })).rejects.toThrow(/check|natural_key/i);
  });

  it('inserts a 2 048-character source with a 512-character query key', async () => {
    const sourcePath = `/${'s'.repeat(2047)}`;
    const sourceQueryKey = `k=${'v'.repeat(510)}`;
    await insertRule({
      sourcePath,
      sourceQueryKey,
      sourceQuery: [['k', 'v'.repeat(510)]],
      queryHandling: 'match',
    });
  });

  it('holds the table-level checks of §1', async () => {
    // 410 ⇔ no target.
    await expect(insertRule({ statusCode: 410, targetKind: 'path' })).rejects.toThrow(/check/i);
    await expect(insertRule({ statusCode: 301, targetKind: 'none', targetPath: null })).rejects.toThrow(/check/i);
    await insertRule({ statusCode: 410, targetKind: 'none', targetPath: null });
    // Exactly the target column of the kind.
    await expect(insertRule({ targetKind: 'url', targetPath: '/x', targetUrl: 'https://a.example/' })).rejects.toThrow(/check/i);
    // keep_remainder only on a prefix rule.
    await expect(insertRule({ keepRemainder: true })).rejects.toThrow(/check/i);
    await insertRule({ matchType: 'prefix', keepRemainder: true });
    // A query condition ⇔ match handling, which only an exact rule takes.
    await expect(insertRule({ queryHandling: 'match' })).rejects.toThrow(/check/i);
    await expect(
      insertRule({ matchType: 'prefix', queryHandling: 'match', sourceQuery: [['a', 'b']], sourceQueryKey: 'a=b' }),
    ).rejects.toThrow(/check/i);
    // An automatic rule targets an entity in a language.
    await expect(insertRule({ origin: 'automatic' })).rejects.toThrow(/check/i);
    await insertRule({
      origin: 'automatic',
      languageCode: 'en-US',
      statusCode: 308,
      targetKind: 'entity',
      targetPath: null,
      targetEntityType: 'category',
      targetEntityId: randomUUID(),
    });
  });

  it('keeps one not-found row per channel and path, and one known address per entity, channel and language', async () => {
    const conn = h.em().getConnection();
    const path = `/missing/${randomUUID()}`;
    const insertPath = () =>
      conn.execute(
        `insert into "url_redirect_not_found_paths" ("id", "sales_channel_id", "path", "truncated", "hits", "first_seen_at", "last_seen_at")
         values (?, ?, ?, false, 1, now(), now())`,
        [randomUUID(), CHANNEL, path],
      );
    await insertPath();
    await expect(insertPath()).rejects.toThrow(/unique|duplicate/i);

    const entityId = randomUUID();
    const insertKnown = () =>
      conn.execute(
        `insert into "url_redirect_known_addresses" ("entity_type", "entity_id", "sales_channel_id", "language_code", "logical_path", "path_hash", "observed_at")
         values ('category', ?, ?, 'en-US', '/a', ?, now())`,
        [entityId, CHANNEL, 'b'.repeat(64)],
      );
    await insertKnown();
    await expect(insertKnown()).rejects.toThrow(/unique|duplicate|pkey/i);
  });

  it('deletes a live test run with its results', async () => {
    const conn = h.em().getConnection();
    const runId = randomUUID();
    await conn.execute(
      `insert into "url_redirect_test_runs" ("id", "sales_channel_id", "base_url", "base_kind", "status", "total", "passed", "failed", "errored", "created_by_admin_user_id", "created_at", "expires_at")
       values (?, ?, 'https://shop.example', 'own_origin', 'queued', 1, 0, 0, 0, ?, now(), now() + interval '14 days')`,
      [runId, CHANNEL, randomUUID()],
    );
    await conn.execute(
      `insert into "url_redirect_test_results" ("run_id", "row_number", "input_url", "hops", "outcome", "chain")
       values (?, 1, '/a', 0, 'pass', '[]')`,
      [runId],
    );
    await conn.execute(`delete from "url_redirect_test_runs" where "id" = ?`, [runId]);
    const left = (await conn.execute(`select count(*)::int as n from "url_redirect_test_results" where "run_id" = ?`, [runId])) as Array<{ n: number }>;
    expect(left[0]?.n).toBe(0);
  });

  it('creates url_redirect_operations with the columns, the kind check and the two indexes of data-model.md §5b (OD-1)', async () => {
    const conn = h.em().getConnection();
    const columns = (await conn.execute(
      `select column_name, data_type, is_nullable, column_default from information_schema.columns
        where table_schema = current_schema() and table_name = 'url_redirect_operations' order by column_name`,
    )) as Array<{ column_name: string; data_type: string; is_nullable: 'YES' | 'NO'; column_default: string | null }>;
    const byName = new Map(columns.map((c) => [c.column_name, c]));
    expect([...byName.keys()].sort()).toEqual(
      [
        'id',
        'kind',
        'rule_count',
        'revert_state',
        'requested_by_admin_user_id',
        'restored_rule_ids',
        'undo_status',
        'undone_at',
        'undo_operation_id',
        'last_conflicts',
        'expires_at',
        'created_at',
      ].sort(),
    );
    expect(byName.get('revert_state')).toMatchObject({ data_type: 'jsonb', is_nullable: 'NO' });
    expect(byName.get('restored_rule_ids')).toMatchObject({ data_type: 'ARRAY', is_nullable: 'NO' });
    expect(byName.get('requested_by_admin_user_id')?.is_nullable).toBe('YES');
    expect(byName.get('last_conflicts')).toMatchObject({ data_type: 'jsonb', is_nullable: 'YES' });
    expect(byName.get('expires_at')?.is_nullable).toBe('NO');

    const insert = (kind: string) =>
      conn.execute(
        `insert into "url_redirect_operations" ("id", "kind", "rule_count", "revert_state", "expires_at", "created_at")
         values (?, ?, 1, '[]', now() + interval '180 days', now())`,
        [randomUUID(), kind],
      );
    await insert('bulk_delete');
    await expect(insert('bulk_disable')).rejects.toThrow(/check/i);
    const stored = (await conn.execute(
      `select "undo_status", "restored_rule_ids" from "url_redirect_operations" order by "created_at" desc limit 1`,
    )) as Array<{ undo_status: string; restored_rule_ids: string[] }>;
    expect(stored[0]).toEqual({ undo_status: 'none', restored_rule_ids: [] });

    const indexes = (await conn.execute(
      `select indexdef from pg_indexes where schemaname = current_schema() and tablename = 'url_redirect_operations'`,
    )) as Array<{ indexdef: string }>;
    const defs = indexes.map((i) => i.indexdef);
    expect(defs.some((d) => /\(created_at DESC\)/.test(d))).toBe(true);
    expect(defs.some((d) => /\(expires_at\)/.test(d))).toBe(true);
  });
});
