import { describe, expect, it, vi } from 'vitest';
import { orgInScope, orgScopeTest, ruleInScope, type OrgConstraint } from './derived-scope.js';

/**
 * Organization ids are compared in one spelling: hyphenated 8-4-4-4-12, lower case. The database
 * reads a uuid in others too, so an id in another form is in no scope but a platform-wide one.
 */
const OWN = 'abcdef00-0000-4000-8000-00000000000a';
const OTHER = 'fedcba00-0000-4000-8000-00000000000f';
const NOBODYS = 'cafe0000-0000-4000-8000-00000000000c';

const QUERY = { sql: 'select 1', params: [] } as const;
const excluding = (ids: readonly string[], load = vi.fn()): OrgConstraint => ({
  kind: 'excluded',
  excludedOrganizationsQuery: QUERY,
  loadReach: async () => {
    load();
    return { excludedOrganizationIds: ids, assignedOrganizationIds: [OWN] };
  },
});

const bare = (id: string) => id.replaceAll('-', '');
/** Spellings of a uuid the database reads as that uuid, upper case apart, and strings it does not. */
const unaccepted = (id: string): Array<[string, string]> => [
  ['no hyphens', bare(id)],
  ['no hyphens, upper case', bare(id).toUpperCase()],
  ['braces', `{${id}}`],
  ['hyphens elsewhere', bare(id).replace(/(.{4})(?=.)/g, '$1-')],
  ['a space around it', ` ${id}`],
  ['a line end after it', `${id}\n`],
  ['another string', 'not-an-id'],
  ['nothing', ''],
];

/** All three single-id questions, which must agree. */
async function answers(constraint: OrgConstraint, id: string): Promise<boolean[]> {
  return [await orgInScope(id, constraint), (await orgScopeTest(constraint))(id), await ruleInScope([id], constraint)];
}
const YES = [true, true, true];
const NO = [false, false, false];

const ARMS: Array<[string, OrgConstraint]> = [
  ['single', { kind: 'single', organizationId: OWN }],
  ['allowed', { kind: 'allowed', organizationIds: [OWN] }],
  ['excluded', excluding([OTHER])],
];

describe.each(ARMS)('organization ids under the `%s` scope', (_arm, constraint) => {
  it('an id in reach is in reach in either letter case', async () => {
    expect(await answers(constraint, OWN)).toEqual(YES);
    expect(await answers(constraint, OWN.toUpperCase())).toEqual(YES);
  });

  it('an id out of reach is out of reach in either letter case', async () => {
    expect(await answers(constraint, OTHER)).toEqual(NO);
    expect(await answers(constraint, OTHER.toUpperCase())).toEqual(NO);
  });

  it.each([...unaccepted(OWN), ...unaccepted(OTHER)])('is out of reach in another form: %s (%s)', async (_name, id) => {
    expect(await answers(constraint, id)).toEqual(NO);
  });
});

describe('organization ids, the rest of the rule', () => {
  it('an id the scope lists in upper case is compared all the same', async () => {
    expect(await answers({ kind: 'single', organizationId: OWN.toUpperCase() }, OWN)).toEqual(YES);
    expect(await answers({ kind: 'allowed', organizationIds: [OWN.toUpperCase()] }, OWN)).toEqual(YES);
    expect(await answers(excluding([OTHER.toUpperCase()]), OTHER)).toEqual(NO);
  });

  it('an organization nobody governs stays in a representative’s reach, in either letter case', async () => {
    expect(await answers(excluding([OTHER]), NOBODYS)).toEqual(YES);
    expect(await answers(excluding([OTHER]), NOBODYS.toUpperCase())).toEqual(YES);
  });

  it('a platform-wide scope is not narrowed', async () => {
    for (const [, id] of unaccepted(OWN)) expect(await answers({ kind: 'all' }, id)).toEqual(YES);
  });

  it('a scope that names no organization reaches none', async () => {
    expect(await answers({ kind: 'single', organizationId: null }, OWN)).toEqual(NO);
    expect(await answers({ kind: 'allowed', organizationIds: [] }, OWN)).toEqual(NO);
  });

  it('puts the scope’s own ids in that spelling once, not at each question', async () => {
    const map = vi.fn(Array.prototype.map);
    const ids = Object.assign([OTHER], { map });
    const constraint = excluding(ids);
    for (let i = 0; i < 5; i += 1) await answers(constraint, OTHER);
    expect(map).toHaveBeenCalledTimes(1);
  });

  it('refuses an id in another form without loading the reach', async () => {
    const load = vi.fn();
    expect(await orgInScope(bare(OTHER), excluding([OTHER], load))).toBe(false);
    expect(load).not.toHaveBeenCalled();
  });
});
