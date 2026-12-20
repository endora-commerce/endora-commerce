import { describe, expect, it } from 'vitest';
import {
  buildDefaultReturnGraph,
  computeDefaultTransitions,
  DEFAULT_RETURN_STATUSES,
  ReturnStatusConfigError,
  ReturnStatusGraph,
  resolveReturnStatusName,
  type ReturnStatusDef,
} from './return-status-graph.js';

describe('ReturnStatusGraph — default seed', () => {
  const graph = buildDefaultReturnGraph();

  it('has exactly one initial status (new)', () => {
    const initials = DEFAULT_RETURN_STATUSES.filter((s) => s.isInitial);
    expect(initials).toHaveLength(1);
    expect(initials[0]!.code).toBe('new');
    expect(graph.initialCode()).toBe('new');
  });

  it('marks rejected / closed / cancelled as terminal', () => {
    expect(graph.isTerminal('rejected')).toBe(true);
    expect(graph.isTerminal('closed')).toBe(true);
    expect(graph.isTerminal('cancelled')).toBe(true);
    expect(graph.isTerminal('new')).toBe(false);
  });

  it('allows the default forward edges', () => {
    expect(graph.canTransition('new', 'authorized')).toBe(true);
    expect(graph.canTransition('authorized', 'received')).toBe(true);
    expect(graph.canTransition('received', 'resolved')).toBe(true);
    expect(graph.canTransition('resolved', 'closed')).toBe(true);
  });

  it('rejects edges that are not configured', () => {
    expect(graph.canTransition('new', 'resolved')).toBe(false);
    expect(graph.canTransition('new', 'closed')).toBe(false);
  });

  it('never allows leaving a terminal status', () => {
    for (const terminal of ['rejected', 'closed', 'cancelled']) {
      expect(graph.allowedTargets(terminal)).toEqual([]);
      expect(graph.canTransition(terminal, 'new')).toBe(false);
    }
  });

  it('passes structural validation', () => {
    expect(() => graph.assertValid()).not.toThrow();
  });

  it('orders allowed targets by weight', () => {
    // from `new`: authorized(20) < rejected(50) < cancelled(70)
    expect(graph.allowedTargets('new')).toEqual(['authorized', 'rejected', 'cancelled']);
  });
});

describe('ReturnStatusGraph — invariants', () => {
  it('rejects a config with no initial status', () => {
    const statuses: ReturnStatusDef[] = DEFAULT_RETURN_STATUSES.map((s) => ({ ...s, isInitial: false }));
    const g = new ReturnStatusGraph(statuses, computeDefaultTransitions());
    expect(() => g.assertValid()).toThrow(ReturnStatusConfigError);
  });

  it('rejects a config with two initial statuses', () => {
    const statuses: ReturnStatusDef[] = DEFAULT_RETURN_STATUSES.map((s) =>
      s.code === 'authorized' ? { ...s, isInitial: true } : { ...s },
    );
    const g = new ReturnStatusGraph(statuses, computeDefaultTransitions());
    expect(() => g.assertValid()).toThrow(/Exactly one initial/);
  });

  it('rejects an edge leaving a terminal status', () => {
    const g = new ReturnStatusGraph(DEFAULT_RETURN_STATUSES.map((s) => ({ ...s })), [
      ...computeDefaultTransitions(),
      { fromStatusCode: 'closed', toStatusCode: 'new', isSystem: false },
    ]);
    expect(() => g.assertValid()).toThrow(/Terminal status/);
  });

  /**
   * `specs/181-guest-complaints/` FR-074 (research R-9): a closed guest case
   * reopened before its erasure would have to leave a terminal status. That
   * cannot happen, so the erasure clock counted from `closed_at` never needs
   * resetting. Pinned here so the requirement fails loudly if the invariant
   * ever changes: even a stored edge out of a terminal status is never taken.
   */
  it('never takes an edge out of a terminal status, even one stored past validation (FR-074)', () => {
    const terminals = DEFAULT_RETURN_STATUSES.filter((s) => s.isTerminal).map((s) => s.code);
    expect(terminals.sort()).toEqual(['cancelled', 'closed', 'rejected']);
    const g = new ReturnStatusGraph(DEFAULT_RETURN_STATUSES.map((s) => ({ ...s })), [
      ...computeDefaultTransitions(),
      ...terminals.map((from) => ({ fromStatusCode: from, toStatusCode: 'new', isSystem: false })),
    ]);
    for (const from of terminals) {
      expect(g.canTransition(from, 'new'), from).toBe(false);
    }
  });

  it('rejects an edge referencing an unknown status', () => {
    const g = new ReturnStatusGraph(DEFAULT_RETURN_STATUSES.map((s) => ({ ...s })), [
      { fromStatusCode: 'new', toStatusCode: 'ghost', isSystem: false },
    ]);
    expect(() => g.assertValid()).toThrow(/unknown status/);
  });
});

describe('resolveReturnStatusName — the buyer-facing label', () => {
  const def = { code: 'new', name: { en: 'New', pl: 'Nowe' }, defaultName: 'New (default)' };

  it('answers the exact language, then its primary subtag', () => {
    expect(resolveReturnStatusName(def, 'pl')).toBe('Nowe');
    expect(resolveReturnStatusName(def, 'pl-PL')).toBe('Nowe');
    expect(resolveReturnStatusName({ ...def, name: { 'pl-PL': 'Nowe' } }, 'pl')).toBe('Nowe');
  });

  it('falls back to defaultName, never to another language, and then to the code', () => {
    expect(resolveReturnStatusName({ ...def, name: { pl: 'Nowe' } }, 'en-US')).toBe('New (default)');
    expect(resolveReturnStatusName({ ...def, name: { pl: '' } }, 'pl')).toBe('New (default)');
    expect(resolveReturnStatusName({ ...def, name: {}, defaultName: '' }, 'de')).toBe('new');
  });
});

/**
 * Issue #2557 — the buyer-facing label in any enabled language follows `pickOperatorText`'s order:
 * the language, its primary language, the status's default name, then its English name.
 */
describe('resolveReturnStatusName — in any enabled language', () => {
  it('answers a name stored for the primary language of the reader', () => {
    const def = { code: 'new', name: { en: 'New', 'de-DE': 'Neu' }, defaultName: 'New' };
    expect(resolveReturnStatusName(def, 'de')).toBe('Neu');
  });

  it('answers the English name when the status has no default name', () => {
    const def = { code: 'new', name: { en: 'New', pl: 'Nowe' }, defaultName: '' };
    expect(resolveReturnStatusName(def, 'de')).toBe('New');
    expect(resolveReturnStatusName({ ...def, name: { 'en-GB': 'New', pl: 'Nowe' } }, 'de')).toBe('New');
  });

  it('skips a blank name and a blank default name', () => {
    expect(resolveReturnStatusName({ code: 'new', name: { de: '  ', en: 'New' }, defaultName: ' ' }, 'de')).toBe('New');
  });
});
