import { describe, expect, it } from 'vitest';
import {
  ORGANIZATION_HOOKABLE_ACTIONS,
  type OrganizationJoinRequestHookData,
  type OrganizationJoinRequestOutbox,
} from './organization-hooks.js';
import { toHookableActionDeclaration } from './command-hooks.js';

describe('ORGANIZATION_HOOKABLE_ACTIONS (176 T021, FR-024)', () => {
  it('declares the seven Organization writes for both phases and the six join-request actions', () => {
    expect(Object.values(ORGANIZATION_HOOKABLE_ACTIONS).map(toHookableActionDeclaration)).toEqual([
      { action: 'organization.create', objectType: 'organization', phases: ['beforeCommit', 'afterCommit'] },
      { action: 'organization.register', objectType: 'organization', phases: ['beforeCommit', 'afterCommit'] },
      { action: 'organization.admin_patch', objectType: 'organization', phases: ['beforeCommit', 'afterCommit'] },
      {
        action: 'organization.set_custom_field_values',
        objectType: 'organization',
        phases: ['beforeCommit', 'afterCommit'],
      },
      {
        action: 'organization.convert_to_company',
        objectType: 'organization',
        phases: ['beforeCommit', 'afterCommit'],
      },
      { action: 'organization.tax_id.change', objectType: 'organization', phases: ['beforeCommit', 'afterCommit'] },
      // `specs/192-organization-merge/` FR-061 — a deployment may veto a merge.
      { action: 'organization.merge.start', objectType: 'organization', phases: ['beforeCommit', 'afterCommit'] },
      // `specs/191-membership-join-requests/` T006 (`contracts/join-requests.md` §1) — the six join-request actions.
      {
        action: 'organization.join_request.create',
        objectType: 'organization_join_request',
        phases: ['beforeCommit', 'afterCommit'],
      },
      { action: 'organization.join_request.submit', objectType: 'organization_join_request', phases: ['afterCommit'] },
      {
        action: 'organization.join_request.approve',
        objectType: 'organization_join_request',
        phases: ['beforeCommit', 'afterCommit'],
      },
      { action: 'organization.join_request.reject', objectType: 'organization_join_request', phases: ['afterCommit'] },
      { action: 'organization.join_request.withdraw', objectType: 'organization_join_request', phases: ['afterCommit'] },
      { action: 'organization.join_request.expire', objectType: 'organization_join_request', phases: ['afterCommit'] },
    ]);
  });

  it('names the join-request refs joinRequest*', () => {
    expect(Object.keys(ORGANIZATION_HOOKABLE_ACTIONS).filter((key) => key.startsWith('joinRequest'))).toEqual([
      'joinRequestCreate',
      'joinRequestSubmit',
      'joinRequestApprove',
      'joinRequestReject',
      'joinRequestWithdraw',
      'joinRequestExpire',
    ]);
  });

  it('carries the placement on the approve hook data and outbox, the target staying organizationId', () => {
    const data: OrganizationJoinRequestHookData = {
      requestId: 'r',
      organizationId: 'target',
      customerAccountId: 'a',
      state: 'approved',
      origin: 'registration',
      routing: 'organization_administrators',
      operatorReason: null,
      salesChannelId: null,
      grantedOrganizationRoleId: 'role',
      placementOrganizationId: 'branch',
      placementIsTarget: false,
    };
    const outbox: OrganizationJoinRequestOutbox = {
      requestId: 'r',
      organizationId: 'target',
      customerAccountId: 'a',
      state: 'approved',
      routing: 'organization_administrators',
      operatorReason: null,
      placementOrganizationId: 'branch',
    };
    expect(data.placementOrganizationId).toBe(outbox.placementOrganizationId);
    expect(outbox.organizationId).toBe('target');
  });
});
