import { describe, expect, it } from 'vitest';
import { routeJoinRequest } from './join-request-routing.js';

/** `specs/191-membership-join-requests/` T045 (research R-12, FR-064, FR-065). */
describe('routeJoinRequest', () => {
  it('routes to the company’s administrators by default', () => {
    expect(routeJoinRequest({ decidedBy: 'organization_administrators', targetStatus: 'active', activeAdministratorCount: 2 })).toEqual({
      routing: 'organization_administrators',
      operatorReason: null,
    });
  });

  it('routes to the operator when the setting says so, whatever the target', () => {
    expect(routeJoinRequest({ decidedBy: 'operator', targetStatus: 'active', activeAdministratorCount: 2 })).toEqual({
      routing: 'operator',
      operatorReason: 'setting',
    });
  });

  it.each(['blocked', 'pending_verification', 'rejected'])('routes a %s target to the operator', (status) => {
    expect(routeJoinRequest({ decidedBy: 'organization_administrators', targetStatus: status, activeAdministratorCount: 1 })).toEqual({
      routing: 'operator',
      operatorReason: 'target_not_active',
    });
  });

  it('routes a company with no active administrator to the operator', () => {
    expect(routeJoinRequest({ decidedBy: 'organization_administrators', targetStatus: 'active', activeAdministratorCount: 0 })).toEqual({
      routing: 'operator',
      operatorReason: 'no_active_administrator',
    });
  });
});
