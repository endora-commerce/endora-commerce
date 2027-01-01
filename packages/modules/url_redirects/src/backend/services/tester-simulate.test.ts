import { describe, expect, it } from 'vitest';
import { buildRedirectMap, URL_REDIRECT_TEST_ADDRESSES_MAX, type CompiledRedirectMap, type RedirectRuleDescriptor } from '@endora-commerce/contracts';
import { sameAddress, simulateRows, type FormerKey, type SimulateChannel } from './tester-simulate.js';
import { TesterService, type TesterServiceDeps } from './tester.service.js';

/**
 * `specs/213-url-redirects/` T101 (User Story 7 scenario 4; research R-9, R-20) — the simulated
 * tester: each address evaluated against the channel's public map and then its lazy set, rule
 * hop by rule hop up to 10, with no network request; the expected target compared after
 * normalisation; a product or blog former key named; a lazy hit reported `restricted`. A simulate
 * runs no Command, writes no row and records no audit entry (review 12).
 */

const CHANNEL = '21300000-0000-4000-8000-0000000001c1';
const channel: SimulateChannel = { id: CHANNEL, languages: ['en'], defaultLanguage: 'en', prefixDefaultLanguage: false };

let seq = 0;
function rule(source: string, target: RedirectRuleDescriptor['target'], extra: Partial<RedirectRuleDescriptor> = {}): RedirectRuleDescriptor {
  seq += 1;
  return {
    id: `21300000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    scope: 'channel',
    matchType: 'exact',
    sourcePath: source,
    sourceQuery: [],
    languageCode: null,
    status: 301,
    queryHandling: 'ignore',
    keepRemainder: false,
    createdAt: '2026-12-19T10:00:00.000Z',
    target,
    ...extra,
  };
}

function map(rules: RedirectRuleDescriptor[]): CompiledRedirectMap {
  return buildRedirectMap({ channelId: CHANNEL, revision: 1, caseSensitive: false, notFoundLog: false, allowedHosts: ['old.example.com'], languages: ['en'] }, rules);
}

const path = (p: string) => ({ kind: 'path' as const, path: p });

const chain = Array.from({ length: 12 }, (_, i) => rule(`/h${i}`, path(`/h${i + 1}`)));
const publicMap = map([
  rule('/old', path('/new')),
  rule('/a', path('/b'), { status: 308 }),
  rule('/b', path('/c')),
  rule('/l1', path('/l2')),
  rule('/l2', path('/l1')),
  rule('/retired', { kind: 'none' }, { status: 410 }),
  rule('/away', { kind: 'url', url: 'https://old.example.com/landing' }),
  rule('/to-hidden', path('/b2b-old')),
  ...chain,
]);
const lazySet = map([rule('/b2b-old', { kind: 'entity', entityType: 'product', entityId: '21300000-0000-4000-8000-0000000009e1' })]);

const noFormer = async () => new Map<string, FormerKey>();

/** The owners' answer over a table of former paths. */
const owners = (table: Record<string, Omit<FormerKey, 'entityType'>>, asked: string[][] = []) => async (items: ReadonlyArray<{ languageCode: string; logicalPath: string }>) => {
  asked.push(items.map((item) => item.logicalPath));
  return new Map(items.flatMap((item) => (table[item.logicalPath] === undefined ? [] : [[`${item.languageCode}\n${item.logicalPath}`, { entityType: 'product', ...table[item.logicalPath]! }] as const])));
};
const redirectsTo = (location: string, hopId = 'former:row') => ({ redirects: true, restricted: false, location, hopId });

describe('simulateRows (213 T101)', () => {
  it('follows a public rule and compares the expected target after normalisation', async () => {
    const out = await simulateRows({ channel, publicMap, lazySet, formerKeys: noFormer, rows: [{ url: '/old', expected: '/NEW/' }, { url: 'https://shop.example.com/old?x=1', expected: '/other' }] });
    expect(out.rows[0]).toEqual({
      rowNumber: 1,
      inputUrl: '/old',
      expectedUrl: '/NEW/',
      tier: 'public',
      firstStatus: 301,
      hops: 1,
      finalUrl: '/new',
      finalStatus: null,
      outcome: 'pass',
      chain: [{ url: '/old', status: 301, ruleId: publicMap.rules.id[publicMap.exact['/old']![0]!] }],
      formerKey: null,
    });
    expect(out.rows[1]).toMatchObject({ rowNumber: 2, outcome: 'fail', finalUrl: '/new', hops: 1 });
    expect(out.counts).toEqual({ total: 2, passed: 1, failed: 1, redirected: 0, gone: 0, noRule: 0, notAddresses: 0, restricted: 0, loops: 0 });
  });

  it('follows rule to rule, and says redirected without an expected target when the chain ends', async () => {
    const out = await simulateRows({ channel, publicMap, lazySet, formerKeys: noFormer, rows: [{ url: '/a' }, { url: '/a', expected: '/c' }] });
    expect(out.rows[0]).toMatchObject({ firstStatus: 308, hops: 2, finalUrl: '/c', outcome: 'redirected' });
    expect(out.rows[0]!.chain.map((hop) => [hop.url, hop.status])).toEqual([
      ['/a', 308],
      ['/b', 301],
    ]);
    expect(out.rows[1]!.outcome).toBe('pass');
  });

  it('reports a loop, and stops after 10 hops', async () => {
    const out = await simulateRows({ channel, publicMap, lazySet, formerKeys: noFormer, rows: [{ url: '/l1' }, { url: '/h0' }, { url: '/h2' }] });
    expect(out.rows[0]).toMatchObject({ outcome: 'loop', hops: 2 });
    expect(out.rows[1]).toMatchObject({ outcome: 'too_many_hops', hops: 10 });
    // Ten rules from /h2 to /h12, which no rule answers: ten hops, and the chain ends.
    expect(out.rows[2]).toMatchObject({ outcome: 'redirected', hops: 10, finalUrl: '/h12' });
    expect(out.counts.loops).toBe(1);
  });

  it('answers a 410 rule as gone, and an off-site target as the end of the chain', async () => {
    const out = await simulateRows({ channel, publicMap, lazySet, formerKeys: noFormer, rows: [{ url: '/retired' }, { url: '/away', expected: 'https://old.example.com/landing' }] });
    expect(out.rows[0]).toMatchObject({ firstStatus: 410, hops: 1, finalUrl: '/retired', finalStatus: 410, outcome: 'gone' });
    expect(out.rows[1]).toMatchObject({ hops: 1, finalUrl: 'https://old.example.com/landing', outcome: 'pass' });
    // A removed page is not the page the row expects, though its address is that one (issue #3219).
    const removed = await simulateRows({ channel, publicMap, lazySet, formerKeys: noFormer, rows: [{ url: '/retired', expected: '/retired' }] });
    expect(removed.rows[0]!.outcome).toBe('fail');
  });

  it('reports an address the lazy set answers as restricted, at the first hop or later (research R-20)', async () => {
    const out = await simulateRows({ channel, publicMap, lazySet, formerKeys: noFormer, rows: [{ url: '/b2b-old', expected: '/x' }, { url: '/to-hidden' }] });
    expect(out.rows[0]).toMatchObject({ tier: 'lazy', firstStatus: 301, outcome: 'restricted', finalUrl: '/b2b-old' });
    expect(out.rows[1]).toMatchObject({ tier: 'public', hops: 2, outcome: 'restricted' });
    expect(out.counts.restricted).toBe(2);
  });

  it('follows a former key its owner redirects, as the storefront does (issue #3219)', async () => {
    const asked: string[][] = [];
    const out = await simulateRows({
      channel,
      publicMap: map([rule('/old', path('/new')), rule('/leads-to-former', path('/p/old-key'))]),
      lazySet,
      formerKeys: owners({ '/p/old-key': redirectsTo('/p/new-key') }, asked),
      rows: [{ url: '/p/old-key', expected: '/p/new-key' }, { url: '/p/old-key' }, { url: '/leads-to-former', expected: '/p/new-key' }, { url: '/nothing-here' }, { url: '/old' }],
    });
    expect(out.rows[0]).toMatchObject({
      tier: 'none',
      firstStatus: 308,
      hops: 1,
      finalUrl: '/p/new-key',
      outcome: 'pass',
      chain: [{ url: '/p/old-key', status: 308, ruleId: 'former:row' }],
      formerKey: { entityType: 'product', redirects: true },
    });
    expect(out.rows[1]).toMatchObject({ hops: 1, outcome: 'redirected' });
    expect(out.rows[2]).toMatchObject({ tier: 'public', firstStatus: 301, hops: 2, finalUrl: '/p/new-key', outcome: 'pass' });
    expect(out.rows[3]).toMatchObject({ outcome: 'no_rule', formerKey: null });
    // One question a round: every address that waits for the owners, then the targets they gave.
    expect(asked).toHaveLength(2);
    expect(asked[0]).toEqual(['/p/old-key', '/nothing-here', '/new']);
  });

  it('names a former key its owner does not redirect now, and goes no further (issue #3219)', async () => {
    const out = await simulateRows({
      channel,
      publicMap,
      lazySet,
      formerKeys: owners({ '/p/old-key': { redirects: false, restricted: false }, '/p/for-some': { redirects: false, restricted: true } }),
      rows: [{ url: '/p/old-key' }, { url: '/p/old-key', expected: '/p/new-key' }, { url: '/p/for-some', expected: '/p/new-key' }],
    });
    expect(out.rows[0]).toMatchObject({ hops: 0, firstStatus: null, finalUrl: '/p/old-key', outcome: 'no_rule', formerKey: { entityType: 'product', redirects: false } });
    expect(out.rows[1]!.outcome).toBe('fail');
    expect(out.rows[2]).toMatchObject({ outcome: 'restricted', formerKey: { redirects: true } });
  });

  it('reports a loop through a former key, and counts its hop towards the limit', async () => {
    const out = await simulateRows({
      channel,
      publicMap: map([rule('/p/new-key', path('/p/old-key')), ...chain.slice(2)]),
      lazySet: map([]),
      formerKeys: owners({ '/p/old-key': redirectsTo('/p/new-key'), '/h12': redirectsTo('/p/x') }),
      rows: [{ url: '/p/old-key' }, { url: '/h2' }],
    });
    expect(out.rows[0]).toMatchObject({ outcome: 'loop', hops: 2 });
    expect(out.rows[1]).toMatchObject({ outcome: 'too_many_hops', hops: 10 });
  });

  it('passes only a compared row: a list of bare addresses says what happened to each (issue #3131)', async () => {
    const rows = [
      { url: '/old' },
      { url: '/no-rule' },
      { url: 'zle adres' },
      { url: '/bad%E0%A4%A' },
      { url: '/retired' },
      { url: 'https://shop.example.com' },
      { url: 'zle adres', expected: '/new' },
      { url: '/no-rule', expected: '/no-rule' },
      { url: '/no-rule', expected: '/new' },
      { url: '/stary adres' },
    ];
    const out = await simulateRows({ channel, publicMap, lazySet, formerKeys: noFormer, rows });
    expect(out.rows[3]).toMatchObject({ tier: 'none', hops: 0, finalUrl: '', chain: [], formerKey: null });
    expect(out.rows.map((row) => row.outcome)).toEqual([
      'redirected',
      'no_rule',
      'not_an_address',
      'not_an_address',
      'gone',
      'no_rule',
      'not_an_address',
      'pass',
      'fail',
      'no_rule',
    ]);
    expect(out.counts).toEqual({ total: 10, passed: 1, failed: 1, redirected: 1, gone: 1, noRule: 3, notAddresses: 3, restricted: 0, loops: 0 });
  });

  it('takes both spellings of an accented address, in the row and in the expected one (issue #3147)', async () => {
    const accented = map([rule('/caf%C3%A9', path('/nowo\u015b\u0107'))]);
    const out = await simulateRows({
      channel,
      publicMap: accented,
      lazySet: map([]),
      formerKeys: noFormer,
      rows: [{ url: '/cafe\u0301', expected: '/nowos\u0301c\u0301' }, { url: '/caf%C3%A9', expected: '/nowo%C5%9B%C4%87' }],
    });
    expect(out.rows.map((row) => row.outcome)).toEqual(['pass', 'pass']);
    // A target is the address the operator wrote: it is sent as it is.
    expect(accented.targets).toEqual(['/nowo\u015b\u0107']);
  });

  it('evaluates a draft of both tiers as it evaluates the compiled ones', async () => {
    const draftPublic = map([rule('/old', path('/draft-target'))]);
    const out = await simulateRows({ channel, publicMap: draftPublic, lazySet: map([]), formerKeys: noFormer, rows: [{ url: '/old' }, { url: '/b2b-old' }] });
    expect(out.rows[0]).toMatchObject({ finalUrl: '/draft-target' });
    expect(out.rows[1]).toMatchObject({ tier: 'none', outcome: 'no_rule' });
  });
});

describe('sameAddress', () => {
  it('compares paths after normalisation, the query as a set, and the origin only when both carry one', () => {
    expect(sameAddress('/new', '/NEW/', { caseSensitive: false })).toBe(true);
    expect(sameAddress('/new', '/NEW', { caseSensitive: true })).toBe(false);
    expect(sameAddress('/new?b=2&a=1', '/new?a=1&b=2', { caseSensitive: false })).toBe(true);
    expect(sameAddress('https://shop.example.com/new', '/new', { caseSensitive: false })).toBe(true);
    expect(sameAddress('https://shop.example.com/new', 'https://other.example.com/new', { caseSensitive: false })).toBe(false);
    expect(sameAddress('https://SHOP.example.com/new', 'https://shop.example.com/new/', { caseSensitive: false })).toBe(true);
    expect(sameAddress('/a%20b', '/a b', { caseSensitive: false })).toBe(true);
  });
});

describe('TesterService.simulate (213 T101, review 12)', () => {
  function service(overrides: Partial<TesterServiceDeps> = {}) {
    const touched: string[] = [];
    const trap = (name: string) => () => {
      touched.push(name);
      throw new Error(`${name} must not be touched by a simulate`);
    };
    const deps = {
      channels: async () => [{ ...channel, active: true, anonymousAccess: true }],
      maps: { publicMap: async () => publicMap, lazySet: async () => lazySet },
      formerKeys: () => noFormer,
      commandBus: { run: trap('commandBus.run') },
      emFactory: trap('emFactory'),
      dispatch: trap('dispatch'),
      settings: trap('settings'),
      ...overrides,
    } as unknown as TesterServiceDeps;
    return { tester: new TesterService(deps), touched };
  }

  it('answers inline, runs no Command and writes nothing', async () => {
    const { tester, touched } = service();
    const out = await tester.simulate({ channelId: CHANNEL, rows: [{ url: '/old', expected: '/new' }] });
    expect(out.channelId).toBe(CHANNEL);
    expect(out.rows[0]!.outcome).toBe('pass');
    expect(touched).toEqual([]);
  });

  it('reads a pasted list or a CSV text', async () => {
    const { tester } = service();
    const out = await tester.simulate({ channelId: CHANNEL, csv: 'url,expected\n/old,/new\n/a\n' });
    expect(out.rows.map((r) => [r.inputUrl, r.outcome])).toEqual([
      ['/old', 'pass'],
      ['/a', 'redirected'],
    ]);
  });

  it('refuses more than 10 000 addresses with URL_REDIRECT_TEST_LIMIT_REACHED, and an unknown channel', async () => {
    const { tester } = service();
    const rows = Array.from({ length: URL_REDIRECT_TEST_ADDRESSES_MAX + 1 }, (_, i) => ({ url: `/x${i}` }));
    await expect(tester.simulate({ channelId: CHANNEL, rows })).rejects.toMatchObject({
      statusCode: 429,
      code: 'URL_REDIRECT_TEST_LIMIT_REACHED',
      details: { limit: 'addresses', max: URL_REDIRECT_TEST_ADDRESSES_MAX },
    });
    await expect(tester.simulate({ channelId: '21300000-0000-4000-8000-0000000001ff', rows: [{ url: '/a' }] })).rejects.toMatchObject({
      code: 'UNKNOWN_SALES_CHANNEL',
    });
  });
});
