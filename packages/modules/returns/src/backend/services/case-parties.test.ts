import { describe, expect, it, vi } from 'vitest';
import { resolveCaseParties, type CasePartyReaders } from './case-parties.js';

/** Issue #3791 — who filed a case, named at read. */
const ACCOUNT = { id: 'c1', firstName: 'Ewa', lastName: 'Nowak', email: 'ewa@example.com', anonymizedAt: null as Date | null };
const COMPANY = { id: 'o1', name: 'Acme', isPersonal: false, deletedAt: null as Date | null, mergedIntoOrganizationId: null as string | null };
const PERSONAL = { ...COMPANY, id: 'o2', name: 'Ewa Nowak', isPersonal: true };

function readers(accounts: Array<typeof ACCOUNT>, organizations: Array<typeof COMPANY>) {
  const customers = vi.fn(async (ids: readonly string[]) => accounts.filter((a) => ids.includes(a.id)));
  const orgs = vi.fn(async (ids: readonly string[]) => organizations.filter((o) => ids.includes(o.id)));
  return {
    customers,
    orgs,
    deps: { customers: { findByIds: customers }, organizations: { findByIds: orgs } } as unknown as CasePartyReaders,
  };
}
const CASE = { id: 'r1', customerAccountId: 'c1', organizationId: 'o1' };

describe('resolveCaseParties', () => {
  it('names both, with one lookup of each owner for a whole page', async () => {
    const { deps, customers, orgs } = readers([ACCOUNT], [COMPANY]);
    const out = await resolveCaseParties(deps, [CASE, { ...CASE, id: 'r2' }, { id: 'guest', customerAccountId: null, organizationId: null }]);
    expect(customers.mock.calls).toEqual([[['c1']]]);
    expect(orgs.mock.calls).toEqual([[['o1']]]);
    expect(out.get('r2')).toEqual({ customer: { id: 'c1', name: 'Ewa Nowak' }, organization: { id: 'o1', name: 'Acme', hasPage: true } });
    expect(out.get('guest')).toEqual({ customer: null, organization: null });
  });

  it('asks nobody when no case has an account', async () => {
    const { deps, customers, orgs } = readers([], []);
    await resolveCaseParties(deps, [{ id: 'guest' }]);
    expect(customers).not.toHaveBeenCalled();
    expect(orgs).not.toHaveBeenCalled();
  });

  it('falls back to the e-mail address of an account without a name', async () => {
    const { deps } = readers([{ ...ACCOUNT, firstName: '', lastName: '' }], [COMPANY]);
    expect((await resolveCaseParties(deps, [CASE])).get('r1')!.customer!.name).toBe('ewa@example.com');
  });

  it.each([
    ['the account is anonymised', [{ ...ACCOUNT, anonymizedAt: new Date() }], {}],
    ['the case was erased', [ACCOUNT], { personalDataErasedAt: new Date() }],
    ['the account is out of the reader’s reach', [], {}],
  ])('names neither the customer nor their personal organization when %s', async (_why, accounts, erased) => {
    const { deps } = readers(accounts, [COMPANY, PERSONAL]);
    const out = await resolveCaseParties(deps, [
      { ...CASE, ...erased },
      { ...CASE, id: 'r2', organizationId: 'o2', ...erased },
    ]);
    expect(out.get('r1')).toMatchObject({ customer: null, organization: { name: 'Acme' } });
    expect(out.get('r2')).toEqual({ customer: null, organization: null });
  });

  it('says a deleted organization has no page, and a merged one has', async () => {
    const gone = { ...COMPANY, deletedAt: new Date() };
    const pageOf = async (organization: typeof COMPANY) =>
      (await resolveCaseParties(readers([ACCOUNT], [organization]).deps, [CASE])).get('r1')!.organization!.hasPage;
    expect(await pageOf(gone)).toBe(false);
    expect(await pageOf({ ...gone, mergedIntoOrganizationId: 'o9' })).toBe(true);
  });
});
