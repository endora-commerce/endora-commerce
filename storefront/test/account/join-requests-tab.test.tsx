import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CompanyJoinRequestView } from '@endora-commerce/contracts';
import { JoinRequestsTab, showsJoinRequestsTab } from '../../components/account/JoinRequestsTab';

/**
 * `specs/191-membership-join-requests/` T063 (FR-060 – FR-063, FR-107;
 * `contracts/storefront-api.md` §4) — the members screen's *Join requests*
 * tab: shown to administrators while something is pending or was decided in
 * the last 90 days; each pending request with its registrant, note, approve
 * and reject; decided rows saying where the person was placed — *Approved —
 * {name}*, or *Approved into a branch* outside the viewer's reach; an empty
 * state; English and Polish.
 */
const noop = async (): Promise<void> => undefined;
const loadPlacements = async () => ({ ok: false as const });
const approveAction = async () => undefined;

const PENDING: CompanyJoinRequestView = {
  id: '00000000-0000-4000-8000-000000000191',
  state: 'pending',
  registrant: { customerAccountId: '00000000-0000-4000-8000-000000000a01', firstName: 'Anna', lastName: 'Nowak', email: 'anna@example.test' },
  requestedName: 'Acme',
  note: 'I run the Gdańsk office',
  createdAt: '2026-11-30T10:00:00.000Z',
  submittedAt: '2026-11-30T10:05:00.000Z',
  expiresAt: '2026-12-14T10:00:00.000Z',
  decidedAt: null,
  decidedByKind: null,
  placement: null,
  grantedRole: null,
  version: 2,
};

const decided = (overrides: Partial<CompanyJoinRequestView>): CompanyJoinRequestView => ({
  ...PENDING,
  id: '00000000-0000-4000-8000-000000000192',
  state: 'approved',
  decidedAt: '2026-12-01T10:00:00.000Z',
  decidedByKind: 'organization_administrator',
  ...overrides,
});

const render = (pending: CompanyJoinRequestView[], recent: CompanyJoinRequestView[], locale = 'en-US') =>
  renderToString(
    <JoinRequestsTab timeZone="Europe/Warsaw"
      pending={pending}
      decided={recent}
      locale={locale}
      loadPlacements={loadPlacements}
      approveAction={approveAction}
      rejectAction={noop}
    />,
  ).replace(/<!-- -->/g, '');

describe('the Join requests tab (T063)', () => {
  it('is shown while something is pending or was decided in 90 days, hidden otherwise', () => {
    expect(showsJoinRequestsTab({ pendingCount: 0, decidedCount: 0 })).toBe(false);
    expect(showsJoinRequestsTab({ pendingCount: 1, decidedCount: 0 })).toBe(true);
    expect(showsJoinRequestsTab({ pendingCount: 0, decidedCount: 2 })).toBe(true);
  });

  it('lists a pending request with its registrant, note, approve and reject', () => {
    const html = render([PENDING], []);
    expect(html).toContain('Anna Nowak');
    expect(html).toContain('anna@example.test');
    expect(html).toContain('I run the Gdańsk office');
    expect(html).toContain('>Approve</button>');
    expect(html).toContain('>Reject</button>');
  });

  it('lets the e-mail break inside its column, so on a phone the actions are a shorter scroll away (issue #3386)', () => {
    expect(render([PENDING], [])).toMatch(/<span class="[^"]*\[overflow-wrap:anywhere\][^"]*">anna@example\.test<\/span>/);
  });

  it('says so when nothing is waiting', () => {
    expect(render([], [])).toContain('No requests are waiting for a decision.');
  });

  it('a decided row names the placement, or says "into a branch" outside reach', () => {
    const html = render(
      [],
      [
        decided({ placement: { isTarget: true, organization: { id: '00000000-0000-4000-8000-000000000c01', name: 'Acme' } } }),
        decided({ id: '00000000-0000-4000-8000-000000000193', placement: { isTarget: false, organization: null } }),
        decided({ id: '00000000-0000-4000-8000-000000000194', state: 'rejected', placement: null }),
      ],
    );
    expect(html).toContain('Approved — Acme');
    expect(html).toContain('Approved into a branch');
    expect(html).toContain('Rejected');
  });

  it('speaks Polish', () => {
    const html = render([PENDING], [decided({ placement: { isTarget: false, organization: null } })], 'pl-PL');
    expect(html).toContain('Zatwierdź');
    expect(html).toContain('Odrzuć');
    expect(html).toContain('Zatwierdzono do oddziału');
  });
});
