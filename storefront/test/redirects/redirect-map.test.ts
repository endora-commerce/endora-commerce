import { describe, expect, it } from 'vitest';
import { compiledRedirectMapSchema } from '@endora-commerce/contracts';
import type { CompiledRedirectMap } from '@endora-commerce/contracts/url-redirect-matcher';
import { matcherVectors, vectorMap, vectorRule } from '@endora-commerce/contracts/url-redirect-matcher.vectors';
import { READ_TIMEOUT_MS } from '../../lib/seo/crawler-policy';
import {
  REDIRECT_MAP_FRESH_FOR_MS,
  REDIRECT_MAP_PATH,
  REDIRECT_MAP_RECENT_FOR_MS,
  createRedirectMapReader,
} from '../../lib/redirects/redirect-map';
import { isCompiledRedirectMap, redirectMapAnswer } from '../../lib/redirects/map-answer';

/**
 * `specs/213-url-redirects/` T046 — how the middleware reads a channel's public redirect map
 * (`contracts/storefront-map.md` §1, research R-2, R-7; review item 1).
 *
 * The reader keeps one entry per channel on `createChannelCache`'s terms — it never rejects, a
 * process that knows nothing waits for its first read once, within the two-second read limit —
 * with a 15 s freshness window and a conditional GET, so a no-change check costs one `304`.
 *
 * What it must never confuse: **only a `503` whose body code is `MODULE_DISABLED` drops the map**
 * (off means absent). A transport failure, a timeout, a `502`, a `504`, a `503` without that code
 * (a proxy's outage page), a `404` from an older backend and an unparseable body each keep the
 * last map — an outage must not switch every redirect off while it lasts.
 *
 * `fetch` and the clock are injected, as in `test/seo/crawler-policy.test.ts`.
 */

type Answer = { status: number; body?: unknown; text?: string; etag?: string } | { throws: unknown };

interface Call {
  url: string;
  headers: Headers;
  signal: AbortSignal | null | undefined;
}

function respond(answer: Answer): Response {
  if ('throws' in answer) throw answer.throws;
  const body = answer.status === 304 ? null : (answer.text ?? JSON.stringify(answer.body ?? {}));
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (answer.etag !== undefined) headers['etag'] = answer.etag;
  return new Response(body, { status: answer.status, headers });
}

function harness(initial: Answer) {
  let answer = initial;
  let now = 1_000_000;
  const calls: Call[] = [];
  const reader = createRedirectMapReader({
    baseUrl: () => 'http://backend.test:3001',
    now: () => now,
    delay: () => new Promise<void>(() => undefined),
    fetch: async (input, init) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers), signal: init?.signal });
      return respond(answer);
    },
  });
  return {
    reader,
    calls,
    answerWith(next: Answer) {
      answer = next;
    },
    advance(ms: number) {
      now += ms;
    },
  };
}

const MAP_A: CompiledRedirectMap = vectorMap([vectorRule({ sourcePath: '/old-a' })], { revision: 1 });
const MAP_B: CompiledRedirectMap = vectorMap([vectorRule({ sourcePath: '/old-b' })], { revision: 2 });
const ok = (map: CompiledRedirectMap, etag = `"${map.channelId}.${map.revision}"`): Answer => ({
  status: 200,
  body: { data: map },
  etag,
});
const MODULE_DISABLED: Answer = {
  status: 503,
  body: { error: { code: 'MODULE_DISABLED', message: "Module 'url_redirects' is currently disabled." } },
};

/** Past the freshness window and past the failure back-off. */
const STALE = REDIRECT_MAP_FRESH_FOR_MS + 10_000;

describe('readKnown', () => {
  it('tells a channel without redirects from a map that could not be read', async () => {
    expect(await harness(ok(MAP_A)).reader.readKnown('b2b')).toEqual({ kind: 'map', map: MAP_A });
    expect(await harness(MODULE_DISABLED).reader.readKnown('b2b')).toEqual({ kind: 'none' });
    expect(await harness({ status: 502 }).reader.readKnown('b2b')).toEqual({ kind: 'unknown' });
  });

  it('counts a backend without the redirects module, which has no such route, as one without redirects', async () => {
    const h = harness({ status: 404, body: { error: { code: 'NOT_FOUND', message: 'Not found.' } } });
    expect(await h.reader.readKnown('b2b')).toEqual({ kind: 'none' });
    h.advance(STALE);
    expect(await h.reader.readKnown('b2b')).toEqual({ kind: 'none' });
    h.advance(STALE);
    h.answerWith(ok(MAP_A));
    expect(await h.reader.readKnown('b2b')).toEqual({ kind: 'map', map: MAP_A });
    h.advance(STALE);
    h.answerWith({ status: 404 });
    expect(await h.reader.readKnown('b2b')).toEqual({ kind: 'map', map: MAP_A });
  });
});

describe('a readable map', () => {
  it('is the map the backend answered, asked for on the request channel', async () => {
    const h = harness(ok(MAP_A));
    expect(await h.reader.read('b2b')).toEqual(MAP_A);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.url).toBe(`http://backend.test:3001${REDIRECT_MAP_PATH}`);
    expect(h.calls[0]?.headers.get('x-sales-channel')).toBe('b2b');
    expect(h.calls[0]?.headers.get('if-none-match')).toBeNull();
  });

  it('is asked for with the two-second read limit — a cold start waits at most that long, once', async () => {
    const h = harness(ok(MAP_A));
    await h.reader.read(undefined);
    expect(h.calls[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(READ_TIMEOUT_MS).toBeLessThanOrEqual(2_000);
  });

  it('is fresh for 15 seconds: no second request inside the window', async () => {
    const h = harness(ok(MAP_A));
    await h.reader.read('b2b');
    h.advance(REDIRECT_MAP_FRESH_FOR_MS - 1);
    expect(await h.reader.read('b2b')).toEqual(MAP_A);
    expect(h.calls).toHaveLength(1);
  });

  it('is checked with a conditional GET once stale; a 304 keeps the map', async () => {
    const h = harness(ok(MAP_A));
    const first = await h.reader.read('b2b');
    h.advance(REDIRECT_MAP_FRESH_FOR_MS);
    h.answerWith({ status: 304 });
    const second = await h.reader.read('b2b');
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]?.headers.get('if-none-match')).toBe(`"${MAP_A.channelId}.1"`);
    expect(second).toBe(first);
    // The 304 counts as an answer: the map is fresh again for another window.
    h.advance(REDIRECT_MAP_FRESH_FOR_MS - 1);
    await h.reader.read('b2b');
    expect(h.calls).toHaveLength(2);
  });

  it('is checked again inside the window when the caller asks for a more recent copy, and not more often than that', async () => {
    const h = harness(ok(MAP_A));
    await h.reader.read('b2b');
    h.advance(REDIRECT_MAP_RECENT_FOR_MS - 1);
    expect(await h.reader.readRecent('b2b')).toEqual(MAP_A);
    expect(h.calls).toHaveLength(1);
    h.advance(1);
    h.answerWith(ok(MAP_B));
    expect(await h.reader.readRecent('b2b')).toEqual(MAP_B);
    expect(h.calls[1]?.headers.get('if-none-match')).toBe(`"${MAP_A.channelId}.1"`);
    await h.reader.readRecent('b2b');
    await h.reader.read('b2b');
    expect(h.calls).toHaveLength(2);
  });

  it('answers the copy it has when the more recent one cannot be read', async () => {
    const h = harness(ok(MAP_A));
    await h.reader.read('b2b');
    h.advance(REDIRECT_MAP_RECENT_FOR_MS);
    h.answerWith({ throws: new Error('connection refused') });
    expect(await h.reader.readRecent('b2b')).toEqual(MAP_A);
  });

  it('is replaced by a newer map', async () => {
    const h = harness(ok(MAP_A));
    await h.reader.read('b2b');
    h.advance(REDIRECT_MAP_FRESH_FOR_MS);
    h.answerWith(ok(MAP_B));
    expect(await h.reader.read('b2b')).toEqual(MAP_B);
  });

  it('is kept per channel: one channel is never answered with another channel’s map', async () => {
    const h = harness(ok(MAP_A));
    await h.reader.read('a');
    h.answerWith(MODULE_DISABLED);
    expect(await h.reader.read('b')).toBeNull();
    expect(await h.reader.read(undefined)).toBeNull();
    expect(await h.reader.read('a')).toEqual(MAP_A);
  });
});

describe('dropping the map (review item 1)', () => {
  it('happens on a 503 whose body code is MODULE_DISABLED', async () => {
    const h = harness(ok(MAP_A));
    await h.reader.read('b2b');
    h.advance(STALE);
    h.answerWith(MODULE_DISABLED);
    expect(await h.reader.read('b2b')).toBeNull();
  });

  it('happens for a map in a format version this storefront does not know', async () => {
    const h = harness(ok(MAP_A));
    await h.reader.read('b2b');
    h.advance(STALE);
    h.answerWith({ status: 200, body: { data: { ...MAP_B, formatVersion: 2 } } });
    expect(await h.reader.read('b2b')).toBeNull();
  });

  it('is undone when the module comes back', async () => {
    const h = harness(MODULE_DISABLED);
    expect(await h.reader.read('b2b')).toBeNull();
    h.advance(STALE);
    h.answerWith(ok(MAP_B));
    expect(await h.reader.read('b2b')).toEqual(MAP_B);
  });
});

describe('keeping the last map', () => {
  const KEEPS: [string, Answer][] = [
    ['a transport failure', { throws: new TypeError('fetch failed') }],
    ['a timeout', { throws: new DOMException('The operation was aborted due to timeout', 'TimeoutError') }],
    ['a 502', { status: 502, text: '<html>Bad gateway</html>' }],
    ['a 504', { status: 504, text: '<html>Gateway timeout</html>' }],
    ['a 503 without the module code', { status: 503, text: '<html>Service unavailable</html>' }],
    ['a 503 with another code', { status: 503, body: { error: { code: 'SERVICE_UNAVAILABLE' } } }],
    ['a 404 from an older backend', { status: 404, body: { error: { code: 'NOT_FOUND' } } }],
    ['an unparseable body', { status: 200, text: '{"data": {' }],
    ['a body that is not a map', { status: 200, body: { data: { formatVersion: 1, channelId: 'x' } } }],
    ['a 500', { status: 500, body: { error: { code: 'INTERNAL' } } }],
  ];

  it.each(KEEPS)('on %s', async (_label, failure) => {
    const h = harness(ok(MAP_A));
    await h.reader.read('b2b');
    h.advance(STALE);
    h.answerWith(failure);
    expect(await h.reader.read('b2b')).toEqual(MAP_A);
  });

  it.each(KEEPS)('answers no map, and never rejects, on %s when nothing was ever known', async (_label, failure) => {
    const h = harness(failure);
    await expect(h.reader.read('b2b')).resolves.toBeNull();
  });
});

describe('the response check', () => {
  it('classifies every status the contract names', () => {
    expect(redirectMapAnswer(200, { data: MAP_A })).toEqual({ kind: 'map', map: MAP_A });
    expect(redirectMapAnswer(304, null)).toEqual({ kind: 'unchanged' });
    expect(redirectMapAnswer(503, { error: { code: 'MODULE_DISABLED' } })).toEqual({ kind: 'absent', reason: 'module_disabled' });
    expect(redirectMapAnswer(200, { data: { ...MAP_A, formatVersion: 2 } })).toEqual({ kind: 'absent', reason: 'format_version' });
    for (const [status, body] of [
      [503, null],
      [503, { error: { code: 'OTHER' } }],
      [502, null],
      [504, null],
      [404, { error: { code: 'NOT_FOUND' } }],
      [500, null],
      [200, null],
      [200, { data: null }],
      [200, { data: { ...MAP_A, entityTargets: {} } }],
    ] as const) {
      expect(redirectMapAnswer(status, body).kind, `${status} ${JSON.stringify(body)}`).toBe('unreadable');
    }
  });
});

describe('isCompiledRedirectMap agrees with compiledRedirectMapSchema', () => {
  const valid = matcherVectors()
    .map((vector) => vector.map)
    .filter((map) => map.entityTargets === undefined);
  const base = MAP_A as unknown as Record<string, unknown>;
  const rules = MAP_A.rules as unknown as Record<string, unknown>;
  const FIXTURES: unknown[] = [
    ...valid,
    vectorMap([]),
    { ...base, entityTargets: { 0: { entityType: 'product', entityId: 'x' } } },
    { ...base, extra: true },
    { ...base, automatic: [0] },
    { ...base, automatic: [-1] },
    { ...base, automatic: [true] },
    { ...base, automatic: undefined },
    { ...base, formatVersion: 2 },
    { ...base, revision: -1 },
    { ...base, revision: 1.5 },
    { ...base, caseSensitive: 'no' },
    { ...base, allowedHosts: [1] },
    { ...base, languages: null },
    { ...base, targets: 'x' },
    { ...base, rules: { ...rules, status: [404] } },
    { ...base, rules: { ...rules, target: [-2] } },
    { ...base, rules: { ...rules, query: [3] } },
    { ...base, rules: { ...rules, language: [1] } },
    { ...base, rules: { ...rules, keepRemainder: ['yes'] } },
    { ...base, rules: { ...rules, id: [7] } },
    { ...base, rules: { ...rules, more: [] } },
    { ...base, exact: { '/a': [-1] } },
    { ...base, exact: { '/a': [0.5] } },
    { ...base, exact: [] },
    { ...base, queryConditions: { 0: [['a']] } },
    { ...base, queryConditions: { 0: [['a', 'b', 'c']] } },
    { ...base, queryConditions: { 0: [['a', 1]] } },
    { ...base, prefixes: { '/a': 'x' } },
    { ...base, patterns: { a: [0, -1] } },
    { ...base, patternSources: { 0: 7 } },
    { ...base, channelId: undefined },
    null,
    [],
    'map',
  ];

  it.each(FIXTURES.map((fixture, i) => [i, fixture]))('on fixture %i', (_i, fixture) => {
    expect(isCompiledRedirectMap(fixture)).toBe(compiledRedirectMapSchema.safeParse(fixture).success);
  });

  it('accepts some fixtures and refuses others — the comparison is not vacuous', () => {
    const verdicts = FIXTURES.map((fixture) => isCompiledRedirectMap(fixture));
    expect(verdicts.filter(Boolean).length).toBeGreaterThan(10);
    expect(verdicts.filter((verdict) => !verdict).length).toBeGreaterThan(20);
  });
});
