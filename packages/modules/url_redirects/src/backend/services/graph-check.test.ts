import { describe, expect, it } from 'vitest';
import { addressClassKey, type AddressClass } from '@endora-commerce/contracts';
import { checkRuleGraph, memoryGraphStore, type GraphChannel, type GraphRule, type GraphRuleStore } from './graph-check.js';

/**
 * `specs/213-url-redirects/` T017 — the one graph check of research R-12, over the contracts
 * matcher on a draft of both tiers: loops, chains, flattening, former keys, pattern targets, and
 * a same-platform absolute target matched on the channel its host belongs to.
 */

const A = '21300000-0000-4000-8000-0000000000a1';
const B = '21300000-0000-4000-8000-0000000000b1';
const CHANNELS: GraphChannel[] = [
  { id: A, defaultLanguage: 'en-US', hosts: ['a.example'], caseSensitive: false },
  { id: B, defaultLanguage: 'en-US', hosts: ['b.example'], caseSensitive: false },
];
const ALLOWED = ['a.example', 'b.example', 'partner.example'];

let seq = 0;
function rule(id: string, source: string, target: string | null, overrides: Partial<GraphRule> = {}): GraphRule {
  seq += 1;
  const kind = target === null ? 'none' : target.startsWith('https://') ? 'url' : 'path';
  return {
    id,
    salesChannelId: A,
    languageCode: null,
    matchType: 'exact',
    sourcePath: source,
    sourcePathFolded: source.toLowerCase(),
    sourceQuery: null,
    queryHandling: 'ignore',
    keepRemainder: false,
    statusCode: target === null ? 410 : 301,
    targetKind: kind,
    targetPath: kind === 'path' ? target : null,
    targetUrl: kind === 'url' ? target : null,
    targetEntityType: null,
    targetEntityId: null,
    enabled: true,
    version: 1,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)),
    ...overrides,
  };
}

/** The stored rules are `rules`; the ones named in `changed` are the drafts being saved. */
const run = (rules: GraphRule[], changed: string[], classify?: Parameters<typeof checkRuleGraph>[0]['classify'], store?: GraphRuleStore) =>
  checkRuleGraph({
    changed: rules.filter((r) => changed.includes(r.id)),
    store: store ?? memoryGraphStore(rules),
    channels: CHANNELS,
    allowedHosts: ALLOWED,
    ...(classify ? { classify } : {}),
  });

describe('checkRuleGraph (213 T017, research R-12)', () => {
  it('finds a loop of two and of three, in cycle order', async () => {
    const two = await run([rule('r1', '/a', '/b'), rule('r2', '/b', '/a')], ['r2']);
    expect(two.loops).toEqual([['r2', 'r1']]);
    const three = await run([rule('r1', '/a', '/b'), rule('r2', '/b', '/c'), rule('r3', '/c', '/a')], ['r3']);
    expect(three.loops).toEqual([['r3', 'r1', 'r2']]);
    expect(three.chains).toEqual([]);
  });

  it('finds a self-loop after normalisation', async () => {
    const report = await run([rule('r1', '/old-page', '/Old-Page/')], ['r1']);
    expect(report.loops).toEqual([['r1']]);
  });

  it('reports a chain with the final target, whichever end the changed rule is', async () => {
    const rules = [rule('new', '/a', '/b'), rule('old', '/b', '/c')];
    const upstream = await run(rules, ['new']);
    expect(upstream.loops).toEqual([]);
    expect(upstream.chains).toEqual([
      { ruleId: 'new', version: 1, via: ['old'], channelId: A, formerKey: false, flattened: { target: { kind: 'path', path: '/c', keepRemainder: false }, statusCode: 301 } },
    ]);
    const downstream = await run(rules, ['old']);
    expect(downstream.chains.map((c) => [c.ruleId, c.via])).toEqual([['new', ['old']]]);
    // Nothing changed ⇒ nothing reported (existing state is the compile's concern).
    expect((await run(rules, [])).chains).toEqual([]);
  });

  it('keeps the upstream status when every hop is permanent, else uses 302', async () => {
    const permanent = await run([rule('new', '/a', '/b', { statusCode: 308 }), rule('old', '/b', '/c', { statusCode: 301 })], ['new']);
    expect(permanent.chains[0]?.flattened?.statusCode).toBe(308);
    const temporary = await run([rule('new', '/a', '/b'), rule('old', '/b', '/c', { statusCode: 307 })], ['new']);
    expect(temporary.chains[0]?.flattened?.statusCode).toBe(302);
  });

  it('flattens a chain ending in a 410 rule to a 410, and follows a pattern hop with its captures', async () => {
    const gone = await run([rule('new', '/a', '/b'), rule('old', '/b', null)], ['new']);
    expect(gone.chains[0]?.flattened).toEqual({ target: { kind: 'none' }, statusCode: 410 });
    const pattern = await run([rule('new', '/x', '/shop/drill'), rule('pat', '/shop/*', '/p/$1', { matchType: 'pattern' })], ['new']);
    expect(pattern.chains[0]?.flattened).toEqual({ target: { kind: 'path', path: '/p/drill', keepRemainder: false }, statusCode: 301 });
  });

  it('treats a target that is a product former key as a chain through its owner', async () => {
    const classify = async (_channelId: string, items: readonly { languageCode: string; logicalPath: string }[]) =>
      new Map<string, AddressClass>(
        items.filter((i) => i.logicalPath === '/p/old-drill').map((i) => [addressClassKey(i.languageCode, i.logicalPath), 'former']),
      );
    const report = await run([rule('new', '/x', '/p/old-drill')], ['new'], classify);
    expect(report.chains).toEqual([{ ruleId: 'new', version: 1, via: [], channelId: A, formerKey: true, flattened: null }]);
  });

  it('only warns for a pattern target whose sentinel substitution matches a rule', async () => {
    const report = await run(
      [rule('pat', '/shop/*', '/catalog/$1', { matchType: 'pattern' }), rule('pre', '/catalog', '/c', { matchType: 'prefix' })],
      ['pat'],
    );
    expect(report.loops).toEqual([]);
    expect(report.chains).toEqual([]);
    expect(report.warnings).toEqual([{ ruleId: 'pat', code: 'PATTERN_TARGET_MAY_CHAIN' }]);
  });

  it('gives entity targets and 410 rules no outgoing edge', async () => {
    const entity = rule('ent', '/a', null, {
      statusCode: 301,
      targetKind: 'entity',
      targetEntityType: 'product',
      targetEntityId: '21300000-0000-4000-8000-0000000000e1',
    });
    const report = await run([entity, rule('g', '/b', null), rule('other', '/c', '/a')], ['ent', 'g']);
    expect(report.loops).toEqual([]);
    // `other` → `ent` is a chain (its target is redirected), but `ent` and `g` start none.
    expect(report.chains.map((c) => c.ruleId)).toEqual(['other']);
    expect(report.chains[0]?.flattened).toEqual({
      target: { kind: 'entity', entityType: 'product', entityId: '21300000-0000-4000-8000-0000000000e1' },
      statusCode: 301,
    });
  });

  it('matches a same-platform absolute target on the channel its host belongs to', async () => {
    const report = await run(
      [
        rule('new', '/x1', 'https://b.example/x'),
        rule('onA', '/x', '/from-a'),
        rule('onB', '/x', '/from-b', { salesChannelId: B }),
      ],
      ['new'],
    );
    expect(report.chains).toEqual([
      { ruleId: 'new', version: 1, via: ['onB'], channelId: A, formerKey: false, flattened: { target: { kind: 'url', url: 'https://b.example/from-b' }, statusCode: 301 } },
    ]);
    // An external host has no edge.
    expect((await run([rule('new', '/x1', 'https://partner.example/x'), rule('onA', '/x', '/y')], ['new'])).chains).toEqual([]);
  });

  it('considers an all-channels rule on every channel and ignores disabled rules', async () => {
    const all = await run([rule('new', '/a', '/b', { salesChannelId: null }), rule('onB', '/b', '/c', { salesChannelId: B })], ['new']);
    expect(all.chains.map((c) => [c.ruleId, c.channelId, c.via])).toEqual([['new', B, ['onB']]]);
    const disabled = await run([rule('new', '/a', '/b'), rule('old', '/b', '/c', { enabled: false })], ['new']);
    expect(disabled.chains).toEqual([]);
  });

  it('flattens a keep-the-rest prefix only through prefix hops, keeping the rest where every hop keeps it (review item 4)', async () => {
    const keep = { matchType: 'prefix' as const, keepRemainder: true };
    // An exact hop answers the bare address only: `/old/foo` still lands on `/mid/foo`, so it is no chain.
    const exactHop = await run([rule('k', '/old', '/mid', keep), rule('e', '/mid', '/new')], ['k']);
    expect(exactHop.chains).toEqual([]);
    expect((await run([rule('k', '/old', '/mid', keep), rule('e', '/mid', '/new')], ['e'])).chains).toEqual([]);
    // A keep-the-rest prefix hop composes: `/old/foo` → `/mid/foo` → `/new/foo`.
    const prefixHop = await run([rule('k', '/old', '/mid', keep), rule('d', '/mid', '/new', keep)], ['k']);
    expect(prefixHop.chains[0]?.flattened).toEqual({ target: { kind: 'path', path: '/new', keepRemainder: true }, statusCode: 301 });
    // A prefix hop that drops the rest drops it for the flattened rule too.
    const dropping = await run([rule('k', '/old', '/mid', keep), rule('d', '/mid', '/new', { matchType: 'prefix' })], ['k']);
    expect(dropping.chains[0]?.flattened).toEqual({ target: { kind: 'path', path: '/new', keepRemainder: false }, statusCode: 301 });
    // The bare address still loops through an exact hop: a loop is a loop.
    expect((await run([rule('k', '/old', '/mid', keep), rule('e', '/mid', '/old')], ['e'])).loops).toEqual([['e', 'k']]);
  });

  it('walks only the changed rule and the rules that feed its source, on its own channels (review: cost)', async () => {
    const memory = memoryGraphStore([rule('new', '/a', '/b'), rule('feeder', '/z', '/a'), rule('onB', '/q', '/r', { salesChannelId: B })]);
    const asked: string[] = [];
    const store: GraphRuleStore = {
      inForce: async (channelId) => {
        asked.push(channelId);
        return memory.inForce(channelId);
      },
      absoluteTargets: () => memory.absoluteTargets(),
    };
    const report = await run([rule('new', '/a', '/b'), rule('feeder', '/z', '/a')], ['new'], undefined, store);
    expect(report.chains.map((c) => [c.ruleId, c.via])).toEqual([['feeder', ['new']]]);
    expect([...new Set(asked)]).toEqual([A]);
  });

  it('reads case sensitivity per channel: /Old → /old is a loop only where case is ignored (ruling Q4)', async () => {
    const rules = [rule('r1', '/Old', '/old')];
    const insensitive = await run(rules, ['r1']);
    expect(insensitive.loops).toEqual([['r1']]);
    const sensitive = await checkRuleGraph({
      changed: rules,
      store: memoryGraphStore(rules),
      channels: CHANNELS.map((c) => ({ ...c, caseSensitive: true })),
      allowedHosts: ALLOWED,
    });
    expect(sensitive.loops).toEqual([]);
    expect(sensitive.chains).toEqual([]);
  });
});
