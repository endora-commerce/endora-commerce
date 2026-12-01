import type { ModuleOrigin } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { PolicyOrderContradictionError, UnorderedPolicyParticipantsError } from './errors.js';
import { orderPolicyParticipants } from './ordering.js';

/**
 * `specs/188-policy-points/` T010 (FR-006, FR-019, research R-4): contributed
 * `chain` participants run in origin tiers — core, package, deployment — and,
 * within a tier, by the dependency closure with `policyOrder` as the
 * tie-break. The default is not ordered here: it always runs first.
 */

const POINT = 'owner.screening';

interface Item {
  readonly moduleId: string;
  readonly participantId: string;
  readonly seq: number;
}

let seq = 0;
const item = (moduleId: string, participantId = 'one'): Item => ({ moduleId, participantId, seq: (seq += 1) });

function order(
  items: readonly Item[],
  origins: Record<string, ModuleOrigin>,
  dependencies: Record<string, readonly string[]> = {},
  tieBreak?: readonly string[],
): string[] {
  return orderPolicyParticipants(POINT, items, { origins, dependencies, tieBreak }).map(
    (entry) => `${entry.moduleId}#${entry.participantId}`,
  );
}

describe('orderPolicyParticipants (188 T010, FR-006)', () => {
  it('runs the core tier, then the package tier, then the deployment tier, with no dependency and no policyOrder (US1-3)', () => {
    const items = [item('zz_deploy'), item('aa_package'), item('mm_core')];
    expect(order(items, { zz_deploy: 'deployment', aa_package: 'package', mm_core: 'core' })).toEqual([
      'mm_core#one',
      'aa_package#one',
      'zz_deploy#one',
    ]);
  });

  it('orders by the dependency closure within a tier', () => {
    const items = [item('b_mod'), item('a_mod')];
    expect(order(items, { a_mod: 'core', b_mod: 'core' }, { a_mod: ['b_mod'] })).toEqual(['b_mod#one', 'a_mod#one']);
  });

  it('refuses an unordered pair within a tier, naming both modules and the point', () => {
    const items = [item('acme_a'), item('acme_b')];
    expect(() => order(items, { acme_a: 'deployment', acme_b: 'deployment' })).toThrow(UnorderedPolicyParticipantsError);
    expect(() => order(items, { acme_a: 'deployment', acme_b: 'deployment' })).toThrow(/acme_a.*acme_b.*owner\.screening.*policyOrder/s);
  });

  it('uses policyOrder as the tie-break within a tier', () => {
    const items = [item('acme_a'), item('acme_b')];
    expect(order(items, { acme_a: 'deployment', acme_b: 'deployment' }, {}, ['acme_b', 'acme_a'])).toEqual([
      'acme_b#one',
      'acme_a#one',
    ]);
  });

  it('refuses a policyOrder entry naming modules of two tiers', () => {
    const items = [item('core_mod'), item('acme_a')];
    expect(() => order(items, { core_mod: 'core', acme_a: 'deployment' }, {}, ['acme_a', 'core_mod'])).toThrow(
      PolicyOrderContradictionError,
    );
  });

  it('refuses a dependency path against the tier order', () => {
    const items = [item('pkg_mod'), item('acme_a')];
    expect(() => order(items, { pkg_mod: 'package', acme_a: 'deployment' }, { pkg_mod: ['acme_a'] })).toThrow(
      PolicyOrderContradictionError,
    );
  });

  it('refuses a policyOrder entry that contradicts a dependency path', () => {
    const items = [item('a_mod'), item('b_mod')];
    expect(() => order(items, { a_mod: 'core', b_mod: 'core' }, { a_mod: ['b_mod'] }, ['a_mod', 'b_mod'])).toThrow(
      PolicyOrderContradictionError,
    );
  });

  it('keeps one module’s registration order', () => {
    const items = [item('acme_a', 'second'), item('acme_a', 'first')];
    expect(order(items, { acme_a: 'deployment' })).toEqual(['acme_a#second', 'acme_a#first']);
  });

  it('gives an identical order for the same input in shuffled arrival order (FR-019)', () => {
    const origins: Record<string, ModuleOrigin> = { c1: 'core', c2: 'core', p1: 'package', d1: 'deployment', d2: 'deployment' };
    const deps = { c2: ['c1'] };
    const items = [item('c1'), item('c2'), item('p1'), item('d1'), item('d2')];
    const expected = order(items, origins, deps, ['d2', 'd1']);
    for (const shuffled of [[...items].reverse(), [items[2]!, items[4]!, items[0]!, items[3]!, items[1]!]]) {
      expect(order(shuffled, origins, deps, ['d2', 'd1'])).toEqual(expected);
    }
    expect(expected).toEqual(['c1#one', 'c2#one', 'p1#one', 'd2#one', 'd1#one']);
  });
});
