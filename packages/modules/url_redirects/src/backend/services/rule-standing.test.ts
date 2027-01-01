import { describe, expect, it } from 'vitest';
import { loopWithOf, ruleStanding, snapshotOf, type CompileSnapshot } from './rule-standing.js';

/**
 * `specs/213-url-redirects/` T154 — a rule's `tier` and `health` read from its channel's last
 * compile (`contracts/admin-api.md` §1, `data-model.md` §1): the tier from the two compiled maps,
 * the health from the stored warnings, and `not_compiled` for anything the last compile did not see.
 */

const COMPILED_AT = new Date('2026-12-18T10:00:00Z');
const BEFORE = new Date('2026-12-18T09:00:00Z');
const AFTER = new Date('2026-12-18T11:00:00Z');

const LANGUAGES = { urlLanguages: [], aliases: [] };

const snapshot = (over: Partial<CompileSnapshot> = {}): CompileSnapshot => ({
  active: true,
  compiledAt: COMPILED_AT,
  publicIds: new Set(['pub']),
  lazyIds: new Set(['lazy']),
  warnings: new Map(),
  languages: LANGUAGES,
  ...over,
});

const rule = (id: string, over: { enabled?: boolean; updatedAt?: Date; sourcePath?: string } = {}) => ({ id, sourcePath: over.sourcePath ?? `/old-${id}`, enabled: over.enabled ?? true, updatedAt: over.updatedAt ?? BEFORE });

describe('ruleStanding (213 T154)', () => {
  it('answers a public rule in_force and a lazy rule in_force_lazy', () => {
    expect(ruleStanding(rule('pub'), snapshot())).toEqual({ tier: 'public', health: 'in_force' });
    expect(ruleStanding(rule('lazy'), snapshot())).toEqual({ tier: 'lazy', health: 'in_force_lazy' });
  });

  it('answers a disabled rule disabled, whatever the compile says', () => {
    expect(ruleStanding(rule('pub', { enabled: false }), snapshot())).toEqual({ tier: 'none', health: 'disabled' });
    expect(ruleStanding(rule('pub', { enabled: false }), null)).toEqual({ tier: 'none', health: 'disabled' });
  });

  it('answers not_compiled for a channel that never compiled, and for a rule changed since the compile', () => {
    expect(ruleStanding(rule('pub'), null)).toEqual({ tier: 'none', health: 'not_compiled' });
    expect(ruleStanding(rule('pub'), snapshot({ compiledAt: null }))).toEqual({ tier: 'none', health: 'not_compiled' });
    expect(ruleStanding(rule('pub', { updatedAt: AFTER }), snapshot())).toEqual({ tier: 'none', health: 'not_compiled' });
  });

  it('answers channel_inactive on an inactive channel', () => {
    expect(ruleStanding(rule('pub'), snapshot({ active: false }))).toEqual({ tier: 'none', health: 'channel_inactive' });
  });

  it('answers source_protected for a source the storefront needs, though the last compile served the rule (#3689)', () => {
    expect(ruleStanding(rule('pub', { sourcePath: '/cart/old' }), snapshot())).toEqual({ tier: 'none', health: 'source_protected' });
    expect(ruleStanding(rule('pub', { sourcePath: '/cart/old', enabled: false }), snapshot()).health).toBe('disabled');
  });

  it.each(['language_not_served', 'unsafe_target', 'shadowed_by_live_page', 'behind_redirect_to_live_page', 'dropped_loop', 'channel_inactive'] as const)(
    'answers a rule the compile dropped with %s',
    (code) => {
      expect(ruleStanding(rule('gone'), snapshot({ warnings: new Map([['gone', [code]]]) }))).toEqual({ tier: 'none', health: code });
    },
  );

  it('answers a rule dropped as a loop member dropped_loop, whatever it was flagged before', () => {
    expect(ruleStanding(rule('gone'), snapshot({ warnings: new Map([['gone', ['target_moved', 'dropped_loop']]]) }))).toEqual({
      tier: 'none',
      health: 'dropped_loop',
    });
  });

  it.each([
    ['pub', 'shadows_live_page', 'public'],
    ['pub', 'target_moved', 'public'],
    ['lazy', 'target_missing', 'lazy'],
    ['lazy', 'target_unavailable', 'lazy'],
    ['lazy', 'lazy_only_when_not_found', 'lazy'],
  ] as const)('answers a rule in force but flagged with its flag (%s, %s)', (id, code, tier) => {
    expect(ruleStanding(rule(id), snapshot({ warnings: new Map([[id, [code]]]) }))).toEqual({ tier, health: code });
  });

  it('puts a missing or unavailable target before a live-page flag, and a live-page flag before a moved target', () => {
    const flags = (codes: string[]) => ruleStanding(rule('lazy'), snapshot({ warnings: new Map([['lazy', codes]]) })).health;
    expect(flags(['target_moved', 'lazy_only_when_not_found', 'target_unavailable'])).toBe('target_unavailable');
    expect(flags(['target_moved', 'lazy_only_when_not_found'])).toBe('lazy_only_when_not_found');
  });

  it('answers not_compiled for an enabled rule the compile neither placed nor flagged (its warning truncated, or saved since)', () => {
    expect(ruleStanding(rule('elsewhere'), snapshot())).toEqual({ tier: 'none', health: 'not_compiled' });
    // A stored `disabled` flag for a rule that is on now: it was switched on after the compile.
    expect(ruleStanding(rule('elsewhere'), snapshot({ warnings: new Map([['elsewhere', ['disabled']]]) }))).toEqual({
      tier: 'none',
      health: 'not_compiled',
    });
  });
});

describe('snapshotOf (213 T154)', () => {
  const map = (ids: string[]) => ({ rules: { id: ids } }) as unknown as Parameters<typeof snapshotOf>[0]['publicMap'];

  it('reads the tiers from the two maps and groups the stored warnings by rule, skipping the truncated count', () => {
    const snap = snapshotOf({
      active: true,
      languages: LANGUAGES,
      publicMap: map(['a']),
      lazySet: map(['b']),
      state: {
        compiledAt: COMPILED_AT,
        warnings: [{ ruleId: 'c', code: 'dropped_loop' }, { ruleId: 'b', code: 'target_missing' }, { ruleId: 'b', code: 'target_moved' }, { truncated: 3 }],
      },
    });
    expect(snap.compiledAt).toEqual(COMPILED_AT);
    expect([...snap.publicIds]).toEqual(['a']);
    expect([...snap.lazyIds]).toEqual(['b']);
    expect(snap.warnings.get('b')).toEqual(['target_missing', 'target_moved']);
    expect(snap.warnings.get('c')).toEqual(['dropped_loop']);
  });

  it('keeps the rules a loop warning names, and none for one stored before they were recorded (#3280)', () => {
    const warnings = [{ ruleId: 'c', code: 'dropped_loop', loopWith: ['a', 'b'] }, { ruleId: 'd', code: 'dropped_loop' }];
    const snap = snapshotOf({ active: true, languages: LANGUAGES, publicMap: map([]), lazySet: map([]), state: { compiledAt: COMPILED_AT, warnings } });
    expect(ruleStanding(rule('c'), snap)).toEqual({ tier: 'none', health: 'dropped_loop', loopWith: ['a', 'b'] });
    expect(ruleStanding(rule('d'), snap)).toEqual({ tier: 'none', health: 'dropped_loop' });
    const stored = new Map([['b', { sourceDisplay: '/B', languageCode: 'de' }]]);
    expect(loopWithOf(['a', 'b'], stored)).toEqual([{ id: 'b', source: '/B', languageCode: 'de' }]);
    expect(loopWithOf(['a'], stored)).toBeUndefined();
    expect(loopWithOf([], stored)).toEqual([]);
    expect(loopWithOf(null, stored)).toBeUndefined();
  });

  it('has no compile time without a state row', () => {
    expect(snapshotOf({ active: true, languages: LANGUAGES, publicMap: map([]), lazySet: map([]), state: null }).compiledAt).toBeNull();
  });
});
