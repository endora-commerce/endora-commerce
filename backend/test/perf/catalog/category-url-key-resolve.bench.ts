// perf-weight: heavy — seeds 20 000 categories and 125 000 key rows and times 1 200 resolves.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { CategoryUrlKeyResolutionService } from '../../../../packages/modules/catalog/src/backend/services/category-url-key-resolution.service.js';

/**
 * Feature 214 (T036; SC-003; research R-14) — resolving a category key on a catalogue of
 * `PERF_CORPUS_SIZE` categories (default 20 000) × 5 channels × 4 languages of keys: per channel a
 * Channel key on a quarter of the categories and a Channel × language key on another quarter in
 * each of the four languages (125 000 rows at the default size).
 *
 * **The gates**:
 * - `GET /api/v1/catalog/categories/resolve/:key` answers in under 20 ms at p95, over a mix of
 *   effective keys (200), Global keys a narrower key overrides (308), other languages' keys (307),
 *   case variants (308) and unknown keys (404);
 * - the storefront tree response grows by no more than 25 % in bytes against the same response
 *   without the field feature 214 adds (`urlKey`) — SC-003 as amended on 2026-12-18 (measured
 *   21.2 % on this fixture).
 *
 * Run: `cd backend && PERF_RUN=true pnpm exec vitest run test/perf/catalog/category-url-key-resolve.bench.ts`
 * (needs Postgres and Redis; read `specs/conventions/backend-test-suite.md` § serial project first).
 * The rows commit; the file deletes its own channels and categories afterwards.
 */

const corpusSize = Number(process.env['PERF_CORPUS_SIZE'] ?? '20000');
const shouldRun = process.env['PERF_RUN'] === 'true';
const LANGUAGES = ['pl-PL', 'en-US', 'de-DE', 'cs-CZ'] as const;
const CHANNELS = 5;
const SAMPLES = 1000;

describe.runIf(shouldRun)('214 T036 bench — resolving a category key', () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const channels: Array<{ id: string; code: string }> = [];
  const ids: string[] = [];
  const slug = (i: number): string => `t214r-${stamp}-${i}`;
  const channelKey = (c: number, i: number): string => `t214r-${stamp}-${i}-c${c}`;
  const languageKey = (c: number, l: number, i: number): string => `t214r-${stamp}-${i}-c${c}-l${l}`;

  const sql = <T = unknown>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute<T[]>(statement, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    for (let c = 0; c < CHANNELS; c++) {
      const id = randomUUID();
      const code = `t214r-${stamp}-${c}`;
      await sql(
        `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "currencies", "default_currency", "prefix_default_language", "active", "created_at", "updated_at")
         values (?, ?, '{"en-US":"T214 bench"}'::jsonb, 'pl-PL', ?::jsonb, '["PLN"]'::jsonb, 'PLN', true, true, now(), now())`,
        [id, code, JSON.stringify(LANGUAGES)],
      );
      channels.push({ id, code });
    }
    // A forest: roots of 10 children of 9 grandchildren each (100 categories per root).
    const rows: Array<[string, string | null, string]> = [];
    let root: string | null = null;
    let child: string | null = null;
    for (let i = 0; i < corpusSize; i++) {
      const id = randomUUID();
      const position = i % 100;
      const parent = position === 0 ? null : position % 10 === 1 ? root : child;
      if (position === 0) root = id;
      else if (position % 10 === 1) child = id;
      rows.push([id, parent, slug(i)]);
      ids.push(id);
    }
    for (let i = 0; i < rows.length; i += 1000) {
      await sql(
        `insert into "categories" ("id", "parent_category_id", "name", "slug", "sort_order", "is_active", "custom_field_values", "created_at", "updated_at")
         select (r->>0)::uuid, (r->>1)::uuid, jsonb_build_object('en-US', 'Category ' || (r->>2), 'pl-PL', 'Kategoria ' || (r->>2)), r->>2, 0, true, '{}'::jsonb, now(), now()
           from jsonb_array_elements(?::jsonb) r`,
        [JSON.stringify(rows.slice(i, i + 1000))],
      );
    }
    const keys: Array<[string, string, string | null, string]> = [];
    for (const [c, channel] of channels.entries()) {
      for (let i = 0; i < corpusSize; i++) {
        if (i % 4 === 1) keys.push([ids[i]!, channel.id, null, channelKey(c, i)]);
        if (i % 4 === 2) LANGUAGES.forEach((language, l) => keys.push([ids[i]!, channel.id, language, languageKey(c, l, i)]));
      }
    }
    for (let i = 0; i < keys.length; i += 2000) {
      await sql(
        `insert into "category_url_keys" ("id", "category_id", "sales_channel_id", "language_code", "key", "created_at", "updated_at")
         select gen_random_uuid(), (r->>0)::uuid, (r->>1)::uuid, r->>2, r->>3, now(), now()
           from jsonb_array_elements(?::jsonb) r`,
        [JSON.stringify(keys.slice(i, i + 2000))],
      );
    }
    await sql(`analyze "categories"`);
    await sql(`analyze "category_url_keys"`);
    process.stdout.write(`[category-url-key-resolve.bench] ${corpusSize} categories, ${keys.length} key rows\n`);
  }, 900_000);

  afterAll(async () => {
    if (!h) return;
    for (const channel of channels) await sql(`delete from "sales_channels" where "id" = ?`, [channel.id]);
    for (let i = ids.length; i > 0; i -= 1000) {
      await sql(`delete from "categories" where "id" = any(array[?]::uuid[])`, [ids.slice(Math.max(0, i - 1000), i)]);
    }
    await teardownBackendServer(h);
  }, 900_000);

  it('resolves in under 20 ms at p95', async () => {
    const statuses = new Map<string, number>();
    const durations: number[] = [];
    for (let n = 0; n < SAMPLES; n++) {
      const c = n % CHANNELS;
      const l = n % LANGUAGES.length;
      const i = Math.floor(((n * 7919) % corpusSize));
      const kind = n % 5;
      const key =
        kind === 0
          ? i % 4 === 1 ? channelKey(c, i) : i % 4 === 2 ? languageKey(c, l, i) : slug(i) // effective
          : kind === 1
            ? slug(i) // a Global key, overridden where a narrower key exists
            : kind === 2
              ? languageKey(c, (l + 1) % LANGUAGES.length, i) // another language's key where one exists
              : kind === 3
                ? slug(i).toUpperCase() // a case variant
                : `t214r-${stamp}-unknown-${n}`;
      const started = performance.now();
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/catalog/categories/resolve/${encodeURIComponent(key)}?language=${LANGUAGES[l]}`,
        headers: { 'x-sales-channel': channels[c]!.code },
      });
      durations.push(performance.now() - started);
      const label = res.statusCode === 200 ? (res.json() as { data: { kind: string } }).data.kind : String(res.statusCode);
      statuses.set(label, (statuses.get(label) ?? 0) + 1);
    }
    durations.sort((a, b) => a - b);
    const p50 = durations[Math.floor(SAMPLES * 0.5)]!;
    const p95 = durations[Math.floor(SAMPLES * 0.95)]!;
    process.stdout.write(
      `[category-url-key-resolve.bench] resolve p50=${p50.toFixed(2)} ms p95=${p95.toFixed(2)} ms answers=${JSON.stringify(Object.fromEntries(statuses))}\n`,
    );
    expect(statuses.get('category')).toBeGreaterThan(0);
    expect(statuses.get('redirect')).toBeGreaterThan(0);
    expect(statuses.get('404')).toBeGreaterThan(0);
    expect(p95).toBeLessThan(20);
  }, 600_000);

  it('the service alone (no HTTP) — recorded, for the route\'s overhead', async () => {
    const service = new CategoryUrlKeyResolutionService(
      () => h.em().fork(),
      (h.container.cradle as unknown as { salesChannelMembershipPort: SalesChannelMembershipPort }).salesChannelMembershipPort,
    );
    const durations: number[] = [];
    for (let n = 0; n < 200; n++) {
      const c = n % CHANNELS;
      const i = Math.floor((n * 7919) % corpusSize);
      const started = performance.now();
      await service
        .resolve(slug(i), {
          resolvedChannel: { id: channels[c]!.id, code: channels[c]!.code, defaultLanguage: 'pl-PL', languages: [...LANGUAGES], prefixDefaultLanguage: true },
        })
        .catch(() => undefined);
      durations.push(performance.now() - started);
    }
    durations.sort((a, b) => a - b);
    process.stdout.write(
      `[category-url-key-resolve.bench] service p50=${durations[100]!.toFixed(2)} ms p95=${durations[190]!.toFixed(2)} ms\n`,
    );
  }, 600_000);

  it('the tree response grows by no more than 25 % in bytes', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/categories',
      headers: { 'x-sales-channel': channels[0]!.code, 'accept-language': 'en-US' },
    });
    expect(res.statusCode).toBe(200);
    type Node = { urlKey?: string; children: Node[] };
    const body = res.json() as { data: Node[] };
    const strip = (nodes: Node[]): Node[] =>
      nodes.map(({ urlKey: _urlKey, children, ...rest }) => ({ ...rest, children: strip(children) }));
    const withFields = Buffer.byteLength(res.body);
    const without = Buffer.byteLength(JSON.stringify({ ...body, data: strip(body.data) }));
    const growth = withFields / without - 1;
    process.stdout.write(
      `[category-url-key-resolve.bench] tree bytes with=${withFields} without=${without} growth=${(growth * 100).toFixed(1)} %\n`,
    );
    expect(growth).toBeLessThanOrEqual(0.25);
  }, 600_000);
});
