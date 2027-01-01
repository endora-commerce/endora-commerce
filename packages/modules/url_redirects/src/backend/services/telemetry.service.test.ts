import { describe, expect, it } from 'vitest';
import {
  URL_REDIRECT_TELEMETRY_COUNT_MAX,
  URL_REDIRECT_TELEMETRY_STORED_MAX,
  type CompiledRedirectMap,
  type UrlRedirectTelemetryBody,
} from '@endora-commerce/contracts';
import { RedisTelemetryStore, TelemetryService, type NotFoundReport, type TelemetryRedis } from './telemetry.service.js';

/**
 * `specs/213-url-redirects/` T094 — the ceilings of a flush. The route is open, so a flush's counts
 * are bounded where they are summed: each rule's and each path's total per flush, and the dropped
 * count, at `URL_REDIRECT_TELEMETRY_COUNT_MAX`; what the persistence reads back from Redis at
 * `URL_REDIRECT_TELEMETRY_STORED_MAX`. The Lua scripts and the Postgres statements that saturate at
 * the stored ceiling are proven on the real stores in `backend/test/contract/url_redirects/telemetry.test.ts`.
 */

const RULE = '21300000-0000-4000-8000-000000009401';
const CHANNEL = '21300000-0000-4000-8000-0000000094c1';
const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const AT = new Date(NOW - 1_000).toISOString();

function service() {
  const recorded: Array<{ ruleId: string; count: number; lastAt: number }> = [];
  const added: NotFoundReport[] = [];
  const dropped: number[] = [];
  const telemetry = new TelemetryService({
    store: {
      async recordHits(hits) {
        recorded.push(...hits);
      },
      async addNotFound(_channelId, _caller, reports) {
        added.push(...reports);
        return 30;
      },
      async addDropped(_channelId, count) {
        dropped.push(count);
      },
    },
    publicMap: async () => ({ rules: { id: [RULE] }, notFoundLog: true }) as unknown as CompiledRedirectMap,
    channels: async () => [],
    reservedSegments: async () => [],
    now: () => NOW,
  });
  const ingest = (body: Partial<UrlRedirectTelemetryBody>) =>
    telemetry.ingest(CHANNEL, { kind: 'direct', address: '192.0.2.1' }, { hits: [], notFound: [], ...body });
  return { ingest, recorded, added, dropped };
}

describe('the ceilings of one flush (213 T094)', () => {
  it('caps a rule repeated 2 000 times at 1 000 000 each at 1 000 000 for the flush', async () => {
    const s = service();
    await s.ingest({ hits: Array.from({ length: 2_000 }, () => ({ ruleId: RULE, count: URL_REDIRECT_TELEMETRY_COUNT_MAX, lastAt: AT })) });
    expect(s.recorded).toEqual([{ ruleId: RULE, count: URL_REDIRECT_TELEMETRY_COUNT_MAX, lastAt: Date.parse(AT) }]);
  });

  it('caps a path reported under several spellings at 1 000 000 for the flush', async () => {
    const s = service();
    await s.ingest({
      notFound: ['/old-x', '/old-x?utm_source=a', '/old-x?utm_source=b'].map((path) => ({
        path,
        count: URL_REDIRECT_TELEMETRY_COUNT_MAX,
        firstAt: AT,
        lastAt: AT,
      })),
    });
    expect(s.added.map((r) => [r.path, r.count])).toEqual([['/old-x', URL_REDIRECT_TELEMETRY_COUNT_MAX]]);
  });

  it('counts the two spellings of an accented address as one path (issue #3147)', async () => {
    const s = service();
    await s.ingest({ notFound: ['/caf\u00e9', '/cafe\u0301', '/caf%C3%A9', '/cafe%CC%81'].map((path) => ({ path, count: 1, firstAt: AT, lastAt: AT })) });
    expect(s.added.map((r) => [r.path, r.count])).toEqual([['/caf%C3%A9', 4]]);
  });

  it('caps the dropped count of a flush at 1 000 000, the store\'s own drops included', async () => {
    const s = service();
    await s.ingest({ notFound: [{ path: '/old-y', count: 1, firstAt: AT, lastAt: AT }], dropped: URL_REDIRECT_TELEMETRY_COUNT_MAX });
    expect(s.dropped).toEqual([URL_REDIRECT_TELEMETRY_COUNT_MAX]);
  });
});

function redisWith(input: { hits?: Record<string, string>; zset?: string[] }): TelemetryRedis & { deleted: string[] } {
  const deleted: string[] = [];
  return {
    deleted,
    eval: async () => 1,
    hmget: async () => [],
    hgetall: async (key) => (key.includes(':nf-seen:') ? {} : (input.hits ?? {})),
    zrange: async (key) => (key.includes(':nf-last:') ? [] : (input.zset ?? [])),
    hincrby: async () => 0,
    expire: async () => 1,
    del: async (...keys) => {
      deleted.push(...keys);
      return keys.length;
    },
  };
}

describe('what the persistence reads back (213 T095)', () => {
  it('clamps a rule count that is not a safe integer to the stored ceiling instead of dropping it', async () => {
    const redis = redisWith({ hits: { [RULE]: '9223372036854775807', [`${RULE}:last`]: String(NOW) } });
    const taken = await new RedisTelemetryStore(redis).takeHits();
    expect(taken.entries).toEqual([{ ruleId: RULE, count: URL_REDIRECT_TELEMETRY_STORED_MAX, lastAt: new Date(NOW) }]);
    await taken.done();
    expect(redis.deleted).toEqual(['url_redirects:hits:flushing']);
  });

  it('clamps a path count past the stored ceiling to it', async () => {
    const redis = redisWith({ zset: ['/old-x', '1e+300'] });
    const taken = await new RedisTelemetryStore(redis).takeNotFound(CHANNEL);
    expect(taken.entries.map((e) => [e.path, e.hits])).toEqual([['/old-x', URL_REDIRECT_TELEMETRY_STORED_MAX]]);
  });
});
