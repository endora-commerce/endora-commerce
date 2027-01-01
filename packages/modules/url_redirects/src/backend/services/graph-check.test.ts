import { describe, expect, it } from 'vitest';
import { addressClassKey, channelUrlLanguageAliases, channelUrlLanguages, type AddressClass } from '@endora-commerce/contracts';
import { GRAPH_WALK_MAX_STEPS, checkRuleGraph, memoryGraphStore, type GraphChannel, type GraphRule, type GraphRuleStore } from './graph-check.js';

/**
 * `specs/213-url-redirects/` T017 — the one graph check of research R-12, over the contracts
 * matcher on a draft of both tiers: loops, chains, flattening, former keys, pattern targets, and
 * a same-platform absolute target matched on the channel its host belongs to.
 */

const A = '21300000-0000-4000-8000-0000000000a1';
const B = '21300000-0000-4000-8000-0000000000b1';
function channel(id: string, host: string, languages: string[], defaultLanguage: string, prefixDefaultLanguage: boolean): GraphChannel {
  const facts = { languages, defaultLanguage, prefixDefaultLanguage };
  return {
    id,
    defaultLanguage,
    hosts: [host],
    caseSensitive: false,
    urlLanguages: channelUrlLanguages(facts),
    aliases: channelUrlLanguageAliases(facts),
  };
}
const CHANNELS: GraphChannel[] = [channel(A, 'a.example', ['en-US'], 'en-US', false), channel(B, 'b.example', ['en-US'], 'en-US', false)];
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

  it('follows a target written in the other spelling of an accented letter: a loop and a chain (issue #3147)', async () => {
    const loop = await run([rule('r1', '/caf%C3%A9', '/cafe\u0301/')], ['r1']);
    expect(loop.loops).toEqual([['r1']]);
    const chain = await run([rule('new', '/a', '/cafe\u0301'), rule('old', '/caf%C3%A9', '/c')], ['new']);
    expect(chain.chains.map((c) => [c.ruleId, c.via])).toEqual([['new', ['old']]]);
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
    // An exact hop answers the bare address only: `/old/foo` still lands on `/mid/foo`, but the bare
    // `/old` takes two hops — an unflattenable chain (review N2, below).
    const exactHop = await run([rule('k', '/old', '/mid', keep), rule('e', '/mid', '/new')], ['k']);
    expect(exactHop.chains.map((c) => [c.ruleId, c.via, c.flattened, c.unflattenable])).toEqual([['k', ['e'], null, 'keep_remainder']]);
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
  describe('language prefixes: each hop is parsed as the storefront parses it (ruling Q1)', () => {
    const on = (c: GraphChannel, rules: GraphRule[], changed: string[]) =>
      checkRuleGraph({ changed: rules.filter((r) => changed.includes(r.id)), store: memoryGraphStore(rules), channels: [c], allowedHosts: ALLOWED });

    it('finds the reviewer loop: raw /en/old → /en/c/x, and an English rule /c/x → /old', async () => {
      const c = channel(A, 'a.example', ['en', 'de'], 'en', true);
      const rules = [rule('raw', '/en/old', '/en/c/x'), rule('lang', '/c/x', '/old', { languageCode: 'en' })];
      expect((await on(c, rules, ['raw'])).loops).toEqual([['raw', 'lang']]);
      // The language rule's first location is its target under its language's prefix (FR-003).
      expect((await on(c, rules, ['lang'])).loops).toEqual([['lang', 'raw']]);
    });

    it('with the default language prefixed, an unprefixed address fans out over every channel language', async () => {
      const c = channel(A, 'a.example', ['en', 'de'], 'en', true);
      // `/c/x` is answered 307 to some language; in German it reaches the German rule and comes back.
      const loop = [rule('raw', '/de/old', '/c/x'), rule('de', '/c/x', '/old', { languageCode: 'de' })];
      expect((await on(c, loop, ['raw'])).loops).toEqual([['raw', 'de']]);
      // No branch returns: `/old` → `/c/x` → `/de/c/x` → `/de/old`, which no raw rule answers.
      const noLoop = [rule('raw', '/old', '/c/x'), rule('de', '/c/x', '/old', { languageCode: 'de' })];
      const report = await on(c, noLoop, ['raw']);
      expect(report.loops).toEqual([]);
      // The branches disagree (German reaches a rule, English does not): a chain nothing can flatten.
      expect(report.chains).toEqual([{ ruleId: 'raw', version: 1, via: ['de'], channelId: A, formerKey: false, flattened: null }]);
    });

    it('with the default language unprefixed, its own prefix is re-parsed and a bare address is the default language', async () => {
      const c = channel(A, 'a.example', ['en', 'de'], 'en', false);
      const viaPrefix = [rule('raw', '/old', '/en/c/x'), rule('lang', '/c/x', '/old', { languageCode: 'en' })];
      expect((await on(c, viaPrefix, ['raw'])).loops).toEqual([['raw', 'lang']]);
      const bare = [rule('raw', '/old', '/c/x'), rule('lang', '/c/x', '/old', { languageCode: 'en' })];
      expect((await on(c, bare, ['raw'])).loops).toEqual([['raw', 'lang']]);
      // A German rule is not reached from the unprefixed default.
      const german = [rule('raw', '/old', '/c/x'), rule('lang', '/c/x', '/old', { languageCode: 'de' })];
      expect((await on(c, german, ['raw'])).loops).toEqual([]);
    });

    it('lets ?lang= on a hop choose its language, as the storefront does (review N4, T134)', async () => {
      // Default unprefixed: /c/x alone is English, so only ?lang=de reaches the German rule.
      const off = channel(A, 'a.example', ['en', 'de'], 'en', false);
      const moved = [rule('raw', '/de/old', '/c/x?lang=de'), rule('de', '/c/x', '/old', { languageCode: 'de' })];
      expect((await on(off, moved, ['raw'])).loops).toEqual([['raw', 'de']]);
      // Default prefixed: /c/x alone fans out and its German branch loops; ?lang=en takes English only.
      const prefixed = channel(A, 'a.example', ['en', 'de'], 'en', true);
      const chosen = [rule('raw', '/de/old', '/c/x?lang=en'), rule('de', '/c/x', '/old', { languageCode: 'de' })];
      expect((await on(prefixed, chosen, ['raw'])).loops).toEqual([]);
    });

    it('bounds the language branches one walk takes, and refuses a walk that reaches the bound (review N5, T135)', async () => {
      // Three languages, the default prefixed: an unprefixed address fans out over all three. At each
      // of ten hops each language has its own rule sending to the next unprefixed address — 3^10 branches.
      const c = channel(A, 'a.example', ['en', 'de', 'fr'], 'en', true);
      const rules = [rule('start', '/s', '/h0')];
      for (let i = 0; i < 10; i++) {
        for (const languageCode of ['en', 'de', 'fr']) {
          rules.push(rule(`${languageCode}${i}`, `/h${i}`, `https://a.example/h${i + 1}`, { languageCode }));
        }
      }
      // Deterministic, not timed: every walk counts its steps through the probe, and none takes more
      // than the bound; this one reaches it, which is what refuses it.
      const stepsPerWalk: number[] = [];
      const report = await checkRuleGraph({
        changed: rules.filter((r) => r.id === 'start'),
        store: memoryGraphStore(rules),
        channels: [c],
        allowedHosts: ALLOWED,
        onWalkStep: (step, walk) => {
          stepsPerWalk[walk] = Math.max(stepsPerWalk[walk] ?? 0, step);
        },
      });
      expect(stepsPerWalk.length).toBeGreaterThan(0);
      expect(Math.max(...stepsPerWalk)).toBe(GRAPH_WALK_MAX_STEPS);
      expect(report.loops.length).toBeGreaterThan(0);
      expect(report.loops[0]?.[0]).toBe('start');
    });

    it('fans a split alias out over its variants', async () => {
      const c = channel(A, 'a.example', ['de', 'en-US', 'en-GB'], 'de', false);
      const rules = [rule('raw', '/en-gb/old', '/en/c/x'), rule('gb', '/c/x', '/old', { languageCode: 'en-GB' })];
      expect((await on(c, rules, ['raw'])).loops).toEqual([['raw', 'gb']]);
    });

    it('matches a file or a language-neutral path on its raw path only', async () => {
      const c = channel(A, 'a.example', ['en', 'de'], 'en', false);
      const file = [rule('raw', '/old', '/img/logo.png'), rule('lang', '/img/logo.png', '/old', { languageCode: 'en' })];
      expect((await on(c, file, ['raw'])).loops).toEqual([]);
      const neutral = [rule('raw', '/old', '/api/x'), rule('lang', '/api/x', '/old', { languageCode: 'en' })];
      expect((await on(c, neutral, ['raw'])).loops).toEqual([]);
      const rawFile = [rule('raw', '/old', '/img/logo.png'), rule('img', '/img/logo.png', '/old')];
      expect((await on(c, rawFile, ['raw'])).loops).toEqual([['raw', 'img']]);
    });
  });

  describe('what a write takes away: the exposure walk (review N1, research R-12 amendment N1)', () => {
    // X exact /a → /b, Y prefix /b → /a, C exact /b → /c: while C is in force, /b is C's.
    const X = (o: Partial<GraphRule> = {}) => rule('X', '/a', '/b', o);
    const Y = (o: Partial<GraphRule> = {}) => rule('Y', '/b', '/a', { matchType: 'prefix', ...o });
    const C = (o: Partial<GraphRule> = {}) => rule('C', '/b', '/c', o);
    const exposing = (stored: GraphRule[], change: 'move' | 'disable' | 'delete', channels: GraphChannel[] = CHANNELS) => {
      const c = stored.find((r) => r.id === 'C') as GraphRule;
      const changed =
        change === 'move'
          ? [{ ...c, sourcePath: '/z', sourcePathFolded: '/z' }]
          : change === 'disable'
            ? [{ ...c, enabled: false }]
            : [];
      return checkRuleGraph({
        changed,
        previous: [c],
        removed: change === 'delete' ? ['C'] : [],
        store: memoryGraphStore(stored),
        channels,
        allowedHosts: ALLOWED,
      });
    };

    it.each(['move', 'disable', 'delete'] as const)('reports the loop X → Y exposed when C is %s-d', async (change) => {
      const report = await exposing([X(), Y(), C()], change);
      expect(report.loops).toEqual([['X', 'Y']]);
      expect(report.chains).toEqual([]);
    });

    it('names the source of every rule of a loop as written, with its language (review of #2726, nit)', async () => {
      const report = await exposing([X({ sourceDisplay: '/A/' }), Y(), C()], 'delete');
      // Without a written form, the stored source stands in.
      expect(report.sources).toMatchObject({ X: { source: '/A/', languageCode: null }, Y: { source: '/b', languageCode: null } });
      const c = channel(A, 'a.example', ['en', 'de'], 'en', true);
      const rules = [
        rule('X', '/a', '/b', { languageCode: 'en', sourceDisplay: '/a' }),
        rule('Y', '/en/b', '/en/a', { matchType: 'prefix' }),
        rule('C', '/en/b', '/c'),
      ];
      expect((await exposing(rules, 'delete', [c])).sources).toMatchObject({ X: { source: '/a', languageCode: 'en' } });
    });

    it.each(['move', 'disable', 'delete'] as const)('reports nothing when Y is absent (%s)', async (change) => {
      const report = await exposing([X(), C()], change);
      expect(report.loops).toEqual([]);
      expect(report.chains).toEqual([]);
    });

    it('reports nothing new for a change to C’s target or status alone', async () => {
      const rules = [X(), Y(), C()];
      const draft = { ...C(), targetPath: '/d', statusCode: 302 as const };
      const base = { store: memoryGraphStore(rules), channels: CHANNELS, allowedHosts: ALLOWED };
      const without = await checkRuleGraph({ ...base, changed: [draft] });
      const withPrevious = await checkRuleGraph({ ...base, changed: [draft], previous: [rules[2] as GraphRule] });
      expect(withPrevious).toEqual(without);
      expect(withPrevious.loops).toEqual([]);
    });

    it('does not report an exposed chain', async () => {
      const report = await exposing([X(), Y({ targetPath: '/d' }), C()], 'delete');
      expect(report.loops).toEqual([]);
      expect(report.chains).toEqual([]);
    });

    it('walks an all-channels C on every channel', async () => {
      const report = await exposing([X({ salesChannelId: B }), Y({ salesChannelId: B }), C({ salesChannelId: null })], 'delete');
      expect(report.loops).toEqual([['X', 'Y']]);
    });

    it('walks a language C’s feeders under its language prefix', async () => {
      const c = channel(A, 'a.example', ['en', 'de'], 'en', true);
      const rules = [rule('X', '/en/a', '/en/b'), rule('Y', '/en/b', '/en/a', { matchType: 'prefix' }), C({ languageCode: 'en' })];
      expect((await exposing(rules, 'move', [c])).loops).toEqual([['X', 'Y']]);
    });

    it('finds a feeder whose same-platform absolute target names channel B’s host when C is on B', async () => {
      const rules = [
        rule('X', '/a', 'https://b.example/b'),
        rule('Y', '/b', 'https://a.example/a', { matchType: 'prefix', salesChannelId: B }),
        C({ salesChannelId: B }),
      ];
      expect((await exposing(rules, 'delete')).loops).toEqual([['X', 'Y']]);
    });

    it('clears when the cycle’s own rule is removed with C', async () => {
      const rules = [X(), Y(), C()];
      for (const gone of ['X', 'Y']) {
        const report = await checkRuleGraph({
          changed: [],
          previous: rules.filter((r) => r.id === 'C' || r.id === gone),
          removed: ['C', gone],
          store: memoryGraphStore(rules),
          channels: CHANNELS,
          allowedHosts: ALLOWED,
        });
        expect(report.loops).toEqual([]);
      }
    });
  });

  describe('what a write takes away: the address the previous state answered (review of #2726, finding 1)', () => {
    // The loop runs through a rule no feeder search finds: a capture target, or a keep-the-rest
    // prefix whose target C never answered. Walking C's own address on the graph after the change finds it.
    const exposing = (stored: GraphRule[], change: 'move' | 'disable' | 'delete', channels: GraphChannel[] = CHANNELS) => {
      const c = stored.find((r) => r.id === 'C') as GraphRule;
      const changed =
        change === 'move'
          ? [{ ...c, sourcePath: '/z', sourcePathFolded: '/z' }]
          : change === 'disable'
            ? [{ ...c, enabled: false }]
            : [];
      return checkRuleGraph({
        changed,
        previous: [c],
        removed: change === 'delete' ? ['C'] : [],
        store: memoryGraphStore(stored),
        channels,
        allowedHosts: ALLOWED,
      });
    };
    const sorted = (loops: string[][]) => loops.map((loop) => [...loop].sort());

    it.each(['move', 'disable', 'delete'] as const)('finds the loop through a capture target when C is %s-d', async (change) => {
      // P pattern /a/* → /b/$1, C exact /b/x → /c, Y prefix /b → /a/x: without C, /a/x → P → /b/x → Y → /a/x.
      const rules = [
        rule('P', '/a/*', '/b/$1', { matchType: 'pattern' }),
        rule('C', '/b/x', '/c'),
        rule('Y', '/b', '/a/x', { matchType: 'prefix' }),
      ];
      expect(sorted((await exposing(rules, change)).loops)).toEqual([['P', 'Y']]);
    });

    it.each(['move', 'disable', 'delete'] as const)('finds the loop through a keep-the-rest prefix when C is %s-d', async (change) => {
      // K keep-the-rest prefix /a → /b, C exact /b/x → /c, Y prefix /b/x → /a/x: without C, /a/x → K → /b/x → Y → /a/x.
      const rules = [
        rule('K', '/a', '/b', { matchType: 'prefix', keepRemainder: true }),
        rule('C', '/b/x', '/c'),
        rule('Y', '/b/x', '/a/x', { matchType: 'prefix' }),
      ];
      expect(sorted((await exposing(rules, change)).loops)).toEqual([['K', 'Y']]);
    });

    it('walks a prefix C on a placeholder segment below its source', async () => {
      // E answers the bare /b/x and stays; C answered only /b/x/…, which Y takes over and P sends back.
      const rules = [
        rule('E', '/b/x', '/safe'),
        rule('C', '/b/x', '/c', { matchType: 'prefix' }),
        rule('Y', '/b', '/a', { matchType: 'prefix', keepRemainder: true }),
        rule('P', '/a/**', '/b/$1', { matchType: 'pattern' }),
      ];
      expect(sorted((await exposing(rules, 'delete')).loops)).toEqual([['P', 'Y']]);
    });

    it('walks a language C’s address under its language prefix', async () => {
      const c = channel(A, 'a.example', ['en', 'de'], 'en', true);
      const rules = [
        rule('P', '/en/a/*', '/en/b/$1', { matchType: 'pattern' }),
        rule('C', '/b/x', '/c', { languageCode: 'en' }),
        rule('Y', '/en/b', '/en/a/x', { matchType: 'prefix' }),
      ];
      expect(sorted((await exposing(rules, 'delete', [c])).loops)).toEqual([['P', 'Y']]);
    });

    it('reports nothing when the rules C leaves behind end somewhere', async () => {
      const rules = [
        rule('P', '/a/*', '/b/$1', { matchType: 'pattern' }),
        rule('C', '/b/x', '/c'),
        rule('Y', '/b', '/d', { matchType: 'prefix' }),
      ];
      const report = await exposing(rules, 'delete');
      expect(report.loops).toEqual([]);
      expect(report.chains).toEqual([]);
    });

    describe('a narrower rule the removed rule was answering for (review of #2726 delta, D1)', () => {
      // C channel prefix /b → /c answers /b/x on A ahead of G, an all-channels exact /b/x → /a/x.
      // P pattern /a/* → /b/$1. Without C, /a/x → P → /b/x → G → /a/x.
      const shadowing = (g: GraphRule, p: GraphRule = rule('P', '/a/*', '/b/$1', { matchType: 'pattern' })) => [
        rule('C', '/b', '/c', { matchType: 'prefix' }),
        g,
        p,
      ];

      it.each(['move', 'disable', 'delete'] as const)('finds the loop G and P close once C is %s-d', async (change) => {
        const rules = shadowing(rule('G', '/b/x', '/a/x', { salesChannelId: null }));
        expect(sorted((await exposing(rules, change)).loops)).toEqual([['G', 'P']]);
      });

      it('finds it with G a pattern narrower than C’s placeholder address', async () => {
        const rules = shadowing(
          rule('G', '/b/x/*', '/a/$1', { matchType: 'pattern', salesChannelId: null }),
          rule('P', '/a/*', '/b/x/$1', { matchType: 'pattern' }),
        );
        expect(sorted((await exposing(rules, 'delete')).loops)).toEqual([['G', 'P']]);
      });

      it('finds it with G a language rule, walked under its language prefix', async () => {
        const c = channel(A, 'a.example', ['en', 'de'], 'en', true);
        const rules = [
          rule('C', '/en/b', '/c', { matchType: 'prefix' }),
          rule('G', '/b/x', '/a/x', { languageCode: 'en', salesChannelId: null }),
          rule('P', '/en/a/*', '/en/b/$1', { matchType: 'pattern' }),
        ];
        expect(sorted((await exposing(rules, 'delete', [c])).loops)).toEqual([['G', 'P']]);
      });

      it('reports nothing when G’s target ends somewhere, or when C never answered G’s address', async () => {
        const ends = shadowing(rule('G', '/b/x', '/d', { salesChannelId: null }));
        expect((await exposing(ends, 'delete')).loops).toEqual([]);
        // C exact /b leaves /b/x to G before and after: whatever G does there, the delete changes nothing.
        const apart = [rule('C', '/b', '/c'), rule('G', '/b/x', '/a/x', { salesChannelId: null }), rule('P', '/a/*', '/b/$1', { matchType: 'pattern' })];
        expect((await exposing(apart, 'delete')).loops).toEqual([]);
      });
    });

    it('starts no walk for a change to C’s target alone', async () => {
      const rules = [
        rule('P', '/a/*', '/b/$1', { matchType: 'pattern' }),
        rule('C', '/b/x', '/c'),
        rule('Y', '/b', '/a/x', { matchType: 'prefix' }),
      ];
      const c = rules[1] as GraphRule;
      const report = await checkRuleGraph({
        changed: [{ ...c, targetPath: '/d' }],
        previous: [c],
        store: memoryGraphStore(rules),
        channels: CHANNELS,
        allowedHosts: ALLOWED,
      });
      expect(report.loops).toEqual([]);
    });
  });

  describe('a loop that was already in force (review of #2726 delta, D3)', () => {
    // L1 /l1 → /l2 and L2 /l2 → /l1 loop already — seeded, as a row saved before the check or a race would be.
    const loop = () => [rule('L1', '/l1', '/l2'), rule('L2', '/l2', '/l1')];
    const sorted = (loops: string[][]) => loops.map((l) => [...l].sort());

    it('marks the loop a delete leads into as pre-existing', async () => {
      // C exact /b → /c answers /b ahead of Y prefix /b → /l1: without C, /b leads into the loop.
      const rules = [...loop(), rule('C', '/b', '/c'), rule('Y', '/b', '/l1', { matchType: 'prefix' })];
      const report = await checkRuleGraph({
        changed: [],
        previous: [rules[2] as GraphRule],
        removed: ['C'],
        store: memoryGraphStore(rules),
        channels: CHANNELS,
        allowedHosts: ALLOWED,
      });
      expect(sorted(report.loops)).toEqual([['L1', 'L2']]);
      expect(sorted(report.preexisting)).toEqual([['L1', 'L2']]);
    });

    it('marks the loop a new rule points into as pre-existing', async () => {
      const report = await run([...loop(), rule('R', '/r', '/l1')], ['R']);
      expect(sorted(report.loops)).toEqual([['L1', 'L2']]);
      expect(sorted(report.preexisting)).toEqual([['L1', 'L2']]);
    });

    it('does not mark a loop the change closes or exposes', async () => {
      const closed = await run([rule('r1', '/a', '/b'), rule('r2', '/b', '/a')], ['r2']);
      expect(closed.loops).toEqual([['r2', 'r1']]);
      expect(closed.preexisting).toEqual([]);
      // X /a → /b and Y prefix /b → /a loop only once C, answering /b, is gone.
      const rules = [rule('X', '/a', '/b'), rule('Y', '/b', '/a', { matchType: 'prefix' }), rule('C', '/b', '/c')];
      const exposed = await checkRuleGraph({
        changed: [],
        previous: [rules[2] as GraphRule],
        removed: ['C'],
        store: memoryGraphStore(rules),
        channels: CHANNELS,
        allowedHosts: ALLOWED,
      });
      expect(exposed.loops).toEqual([['X', 'Y']]);
      expect(exposed.preexisting).toEqual([]);
    });
  });

  describe('a keep-the-rest prefix followed by a non-prefix rule (review N2, research R-12 amendment N2)', () => {
    const keep = { matchType: 'prefix' as const, keepRemainder: true };
    const unflattenable = (report: Awaited<ReturnType<typeof checkRuleGraph>>) =>
      report.chains.map((c) => ({ ruleId: c.ruleId, via: c.via, flattened: c.flattened, unflattenable: c.unflattenable }));

    it.each(['X', 'Y'])('refuses X keep-the-rest /old → /mid then Y exact /mid → /new as unflattenable, %s saved second', async (second) => {
      const report = await run([rule('X', '/old', '/mid', keep), rule('Y', '/mid', '/new')], [second]);
      expect(unflattenable(report)).toEqual([{ ruleId: 'X', via: ['Y'], flattened: null, unflattenable: 'keep_remainder' }]);
    });

    it('holds with Y a pattern rule', async () => {
      const rules = [rule('X', '/old', '/shop/x', keep), rule('Y', '/shop/*', '/new/$1', { matchType: 'pattern' })];
      for (const second of ['X', 'Y']) {
        expect(unflattenable(await run(rules, [second]))).toEqual([{ ruleId: 'X', via: ['Y'], flattened: null, unflattenable: 'keep_remainder' }]);
      }
    });

    it('leaves Y a keep-the-rest prefix, and X without keep-the-rest, an ordinary flattenable chain', async () => {
      const prefixY = await run([rule('X', '/old', '/mid', keep), rule('Y', '/mid', '/new', keep)], ['X']);
      expect(prefixY.chains[0]?.unflattenable).toBeUndefined();
      expect(prefixY.chains[0]?.flattened).toEqual({ target: { kind: 'path', path: '/new', keepRemainder: true }, statusCode: 301 });
      const plainX = await run([rule('X', '/old', '/mid', { matchType: 'prefix' }), rule('Y', '/mid', '/new')], ['X']);
      expect(plainX.chains[0]?.unflattenable).toBeUndefined();
      expect(plainX.chains[0]?.flattened).toEqual({ target: { kind: 'path', path: '/new', keepRemainder: false }, statusCode: 301 });
    });

    it('reports nothing when an exact rule intercepts X’s bare source', async () => {
      const report = await run([rule('X', '/old', '/mid', keep), rule('Y', '/mid', '/new'), rule('E', '/old', '/new')], ['Y']);
      expect(report.chains).toEqual([]);
      expect(report.loops).toEqual([]);
    });

    it('judges a language X on its own language’s bare source', async () => {
      const c = channel(A, 'a.example', ['en', 'de'], 'en', true);
      const on = (rules: GraphRule[]) =>
        checkRuleGraph({ changed: rules.filter((r) => r.id === 'Y'), store: memoryGraphStore(rules), channels: [c], allowedHosts: ALLOWED });
      const X = rule('X', '/old', '/mid', { ...keep, languageCode: 'en' });
      const Y = rule('Y', '/en/mid', '/en/new');
      expect(unflattenable(await on([X, Y]))).toEqual([{ ruleId: 'X', via: ['Y'], flattened: null, unflattenable: 'keep_remainder' }]);
      // A German interceptor does not answer English /old; an English one does.
      expect(unflattenable(await on([X, Y, rule('E', '/old', '/x', { languageCode: 'de' })]))).toHaveLength(1);
      expect(await on([X, Y, rule('E', '/old', '/x', { languageCode: 'en' })])).toMatchObject({ chains: [] });
    });
  });

  describe('a removal that leaves a keep-the-rest prefix into a non-prefix rule: a warning (review of #2726, nit on N2)', () => {
    const keep = { matchType: 'prefix' as const, keepRemainder: true };
    const removing = (stored: GraphRule[], change: 'move' | 'disable' | 'delete') => {
      const c = stored.find((r) => r.id === 'C') as GraphRule;
      const changed =
        change === 'move'
          ? [{ ...c, sourcePath: '/z', sourcePathFolded: '/z' }]
          : change === 'disable'
            ? [{ ...c, enabled: false }]
            : [];
      return checkRuleGraph({
        changed,
        previous: [c],
        removed: change === 'delete' ? ['C'] : [],
        store: memoryGraphStore(stored),
        channels: CHANNELS,
        allowedHosts: ALLOWED,
      });
    };
    const left = {
      ruleId: 'K',
      code: 'KEEP_REMAINDER_CHAIN_LEFT',
      via: ['Y'],
      left: { source: '/old', languageCode: null },
      exposedBy: ['C'],
    };

    it.each(['move', 'disable', 'delete'] as const)('warns when C answered K’s bare source (%s), and refuses nothing', async (change) => {
      // K keep-the-rest /old → /mid, Y exact /mid → /new, C exact /old → /new: without C, the bare /old takes two hops.
      const report = await removing([rule('K', '/old', '/mid', keep), rule('Y', '/mid', '/new'), rule('C', '/old', '/new')], change);
      expect(report.warnings).toEqual([left]);
      expect(report.loops).toEqual([]);
      expect(report.chains).toEqual([]);
    });

    it('warns when C answered K’s target and an all-channels exact rule takes it over', async () => {
      const rules = [
        rule('K', '/old', '/mid', keep),
        rule('C', '/mid', '/z', keep),
        rule('Y', '/mid', '/new', { salesChannelId: null }),
      ];
      const report = await removing(rules, 'delete');
      expect(report.warnings).toEqual([left]);
      expect(report.chains).toEqual([]);
    });

    it('names only the removed rule that answered for the one left (T140)', async () => {
      const stored = [rule('K', '/old', '/mid', keep), rule('Y', '/mid', '/new'), rule('C', '/old', '/new'), rule('D', '/other', '/new')];
      const report = await checkRuleGraph({
        changed: [],
        previous: stored.filter((r) => r.id === 'C' || r.id === 'D'),
        removed: ['C', 'D'],
        store: memoryGraphStore(stored),
        channels: CHANNELS,
        allowedHosts: ALLOWED,
      });
      expect(report.warnings).toEqual([left]);
    });

    it('warns of nothing when the rule left is removed with it (T140)', async () => {
      const stored = [rule('K', '/old', '/mid', keep), rule('Y', '/mid', '/new'), rule('C', '/old', '/new')];
      const report = await checkRuleGraph({
        changed: [],
        previous: stored.filter((r) => r.id !== 'Y'),
        removed: ['C', 'K'],
        store: memoryGraphStore(stored),
        channels: CHANNELS,
        allowedHosts: ALLOWED,
      });
      expect(report.warnings).toEqual([]);
    });

    it('warns of nothing when the next rule keeps the rest too, or another rule still answers the bare source', async () => {
      const prefixY = await removing([rule('K', '/old', '/mid', keep), rule('Y', '/mid', '/new', keep), rule('C', '/old', '/new')], 'delete');
      expect(prefixY.warnings).toEqual([]);
      const stillAnswered = await removing(
        [
          rule('K', '/old/a', '/mid', keep),
          rule('Y', '/mid', '/new'),
          rule('C', '/old/a', '/new'),
          rule('E', '/old/*', '/new', { matchType: 'pattern' }),
        ],
        'delete',
      );
      expect(stillAnswered.warnings).toEqual([]);
    });
  });

  describe('pattern targets: the sentinel probe is walked like any other target (ruling Q2)', () => {
    it('refuses a pattern rule whose target returns to itself as a loop', async () => {
      const same = await run([rule('pat', '/shop/*', '/shop/$1', { matchType: 'pattern' })], ['pat']);
      expect(same.loops).toEqual([['pat']]);
      expect(same.warnings).toEqual([]);
      const growing = await run([rule('pat', '/a/*', '/a/$1-x', { matchType: 'pattern' })], ['pat']);
      expect(growing.loops).toEqual([['pat']]);
    });

    it('refuses a cycle through the start rule and only warns for one that does not contain it', async () => {
      const through = await run(
        [rule('pat', '/a/*', '/b/$1', { matchType: 'pattern' }), rule('back', '/b/*', '/a/$1', { matchType: 'pattern' })],
        ['pat'],
      );
      expect(through.loops).toEqual([['pat', 'back']]);
      const elsewhere = await run(
        [
          rule('pat', '/shop/*', '/b/$1', { matchType: 'pattern' }),
          rule('b', '/b/*', '/c/$1', { matchType: 'pattern' }),
          rule('c', '/c/*', '/b/$1', { matchType: 'pattern' }),
        ],
        ['pat'],
      );
      expect(elsewhere.loops).toEqual([]);
      expect(elsewhere.warnings).toEqual([{ ruleId: 'pat', code: 'PATTERN_TARGET_MAY_CHAIN' }]);
    });
  });
});
