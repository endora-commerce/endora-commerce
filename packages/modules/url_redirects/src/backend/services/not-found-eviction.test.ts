import { describe, expect, it } from 'vitest';
import { selectEvictions, type EvictionCandidate } from './not-found-eviction.js';

/**
 * `specs/213-url-redirects/` T095a (ruling OQ-4; research R-10) — which logged paths leave a
 * channel's log at its bound: the least recently hit first, paths hit only once before paths hit
 * more often, ties broken by path. A flood of one-off paths never pushes out a path that keeps
 * being requested.
 */

const DAY = 24 * 60 * 60_000;
const NOW = Date.parse('2026-12-19T12:00:00.000Z');

function row(path: string, hits: number, lastSeenAt: number): EvictionCandidate {
  return { id: `id-${path}`, path, hits, lastSeenAt: new Date(lastSeenAt) };
}

describe('selectEvictions (213 T095a)', () => {
  it('evicts nothing at or under the bound', () => {
    const rows = [row('/a', 1, NOW), row('/b', 2, NOW)];
    expect(selectEvictions(rows, 2)).toEqual([]);
    expect(selectEvictions(rows, 5)).toEqual([]);
  });

  it('evicts the least recently hit first', () => {
    const rows = [row('/new', 3, NOW), row('/old', 3, NOW - 3 * DAY), row('/mid', 3, NOW - DAY)];
    expect(selectEvictions(rows, 1).map((r) => r.path)).toEqual(['/old', '/mid']);
  });

  it('evicts a path hit once before a path hit more often, however recent', () => {
    const rows = [row('/repeated-old', 5, NOW - 30 * DAY), row('/once-new', 1, NOW)];
    expect(selectEvictions(rows, 1).map((r) => r.path)).toEqual(['/once-new']);
  });

  it('breaks ties by path, so two runs over the same rows agree', () => {
    const rows = [row('/c', 1, NOW), row('/a', 1, NOW), row('/b', 1, NOW)];
    expect(selectEvictions(rows, 1).map((r) => r.path)).toEqual(['/a', '/b']);
    expect(selectEvictions([...rows].reverse(), 1).map((r) => r.path)).toEqual(['/a', '/b']);
  });

  it('keeps every real path through a flood of one-off junk paths', () => {
    const real = Array.from({ length: 20_000 }, (_, i) => row(`/real-${i}`, 2 + (i % 5), NOW - 7 * DAY + i * 1_000));
    // An hour of junk, each path requested once, all of them newer than every real path.
    const junk = Array.from({ length: 50_000 }, (_, i) => row(`/junk-${i}`, 1, NOW - 60 * 60_000 + i * 50));
    const evicted = selectEvictions([...junk, ...real], 20_000);
    expect(evicted).toHaveLength(50_000);
    expect(evicted.every((r) => r.path.startsWith('/junk-'))).toBe(true);
  });

  it('does not change the rows it is given', () => {
    const rows = [row('/b', 1, NOW), row('/a', 1, NOW - DAY)];
    const copy = rows.map((r) => ({ ...r }));
    selectEvictions(rows, 1);
    expect(rows).toEqual(copy);
  });
});
