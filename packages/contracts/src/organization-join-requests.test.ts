import { describe, expect, it } from 'vitest';
import {
  ORGANIZATION_JOIN_REQUEST_OPEN_STATES,
  ORGANIZATION_JOIN_REQUEST_STATES,
  REGISTRATION_CONFLICT_POLICY_POINT,
  RegistrationConflictInputSchema,
  RegistrationConflictVerdictSchema,
  adminJoinRequestListQuerySchema,
  adminJoinRequestListResponseSchema,
  adminJoinRequestViewSchema,
  approveJoinRequestBodySchema,
  companyJoinRequestListQuerySchema,
  companyJoinRequestListResponseSchema,
  companyJoinRequestViewSchema,
  joinRequestPlacementListSchema,
  organizationJoinRequestNotApprovableIssueSchema,
  organizationJoinRequestViewSchema,
  registrantJoinRequestResponseSchema,
  registrantJoinRequestViewSchema,
  rejectJoinRequestBodySchema,
  withdrawJoinRequestBodySchema,
} from './organization-join-requests.js';
import { organizationMemberListResponseSchema } from './organizations.js';
import { toPolicyPointDeclaration } from './policy-points.js';

/**
 * `specs/191-membership-join-requests/` T004 — the join-request shapes of
 * `contracts/join-requests.md` §2, `storefront-api.md` §2 – §3,
 * `admin-api.md` §2 and `registration-conflict-policy.md` §2.
 */

const ID = '00000000-0000-4000-8000-000000000191';
const TARGET = '00000000-0000-4000-8000-000000000192';
const BRANCH = '00000000-0000-4000-8000-000000000193';
const ACCOUNT = '00000000-0000-4000-8000-000000000194';
const ROLE = '00000000-0000-4000-8000-000000000195';
const AT = '2026-12-01T10:00:00.000Z';

const view = {
  id: ID,
  organizationId: TARGET,
  customerAccountId: ACCOUNT,
  state: 'approved',
  origin: 'registration',
  routing: 'organization_administrators',
  operatorReason: null,
  requestedName: 'Acme',
  note: null,
  decidedAt: AT,
  decidedByKind: 'organization_administrator',
  rejectionReason: null,
  placementOrganizationId: BRANCH,
  grantedOrganizationRoleId: ROLE,
  submittedAt: AT,
  expiresAt: AT,
  version: 3,
  createdAt: AT,
};

const companyView = {
  id: ID,
  state: 'approved',
  registrant: { customerAccountId: ACCOUNT, firstName: 'Anna', lastName: 'Nowak', email: 'anna@example.test' },
  requestedName: null,
  note: null,
  createdAt: AT,
  submittedAt: AT,
  expiresAt: AT,
  decidedAt: AT,
  decidedByKind: 'operator',
  placement: { isTarget: false, organization: null },
  grantedRole: null,
  version: 2,
};

describe('join-request states', () => {
  it('lists the six states and the two open ones', () => {
    expect(ORGANIZATION_JOIN_REQUEST_STATES).toEqual([
      'awaiting_email_confirmation',
      'pending',
      'approved',
      'rejected',
      'withdrawn',
      'expired',
    ]);
    expect(ORGANIZATION_JOIN_REQUEST_OPEN_STATES).toEqual(['awaiting_email_confirmation', 'pending']);
  });

  it('names the four refusal tokens of NOT_APPROVABLE', () => {
    expect(organizationJoinRequestNotApprovableIssueSchema.options).toEqual([
      'target_not_active',
      'placement_not_active',
      'account_unavailable',
      'account_moved',
    ]);
  });
});

describe('organizationJoinRequestViewSchema', () => {
  it('parses the server-side view with its placement', () => {
    expect(organizationJoinRequestViewSchema.parse(view).placementOrganizationId).toBe(BRANCH);
  });

  it('refuses an unknown state', () => {
    expect(organizationJoinRequestViewSchema.safeParse({ ...view, state: 'parked' }).success).toBe(false);
  });
});

describe('the narrower views', () => {
  it('the registrant’s view names no target and no placement', () => {
    const parsed = registrantJoinRequestViewSchema.parse({
      id: ID,
      state: 'pending',
      requestedTaxId: 'PL1234567890',
      requestedName: 'Acme',
      note: 'Hello',
      createdAt: AT,
      expiresAt: AT,
      decidedAt: null,
      rejectionReason: null,
      version: 1,
    });
    expect(Object.keys(registrantJoinRequestViewSchema.shape)).not.toContain('organizationId');
    expect(Object.keys(registrantJoinRequestViewSchema.shape)).not.toContain('placement');
    expect(parsed.requestedTaxId).toBe('PL1234567890');
  });

  it('the company view carries the placement, unnamed outside reach', () => {
    expect(companyJoinRequestViewSchema.parse(companyView).placement).toEqual({ isTarget: false, organization: null });
    expect(
      companyJoinRequestViewSchema.parse({
        ...companyView,
        placement: { isTarget: true, organization: { id: TARGET, name: 'Acme' } },
        grantedRole: { id: ROLE, name: 'Member', kind: 'member' },
      }).grantedRole?.kind,
    ).toBe('member');
  });

  it('the admin view adds the target, routing, origin and channel', () => {
    const parsed = adminJoinRequestViewSchema.parse({
      ...companyView,
      organization: { id: TARGET, name: 'Acme', status: 'active' },
      routing: 'operator',
      operatorReason: 'no_active_administrator',
      origin: 'port',
      salesChannelId: null,
    });
    expect(parsed.organization.status).toBe('active');
  });
});

describe('the placement list', () => {
  it('parses items in path order with their roles and default role', () => {
    const parsed = joinRequestPlacementListSchema.parse({
      items: [
        {
          organizationId: TARGET,
          name: 'Acme',
          isTarget: true,
          parentOrganizationId: null,
          depth: 0,
          roles: [{ id: ROLE, name: 'Member', kind: 'member' }],
          defaultOrganizationRoleId: ROLE,
        },
      ],
      total: 1,
    });
    expect(parsed.items[0]?.isTarget).toBe(true);
  });
});

describe('the request bodies', () => {
  it('approve takes an optional placement and role and a required version', () => {
    expect(approveJoinRequestBodySchema.parse({ expectedVersion: 2 })).toEqual({ expectedVersion: 2 });
    expect(approveJoinRequestBodySchema.parse({ placementOrganizationId: BRANCH, organizationRoleId: ROLE, expectedVersion: 2 }))
      .toMatchObject({ placementOrganizationId: BRANCH });
    expect(approveJoinRequestBodySchema.safeParse({ placementOrganizationId: 'branch', expectedVersion: 2 }).success).toBe(false);
    expect(approveJoinRequestBodySchema.safeParse({}).success).toBe(false);
  });

  it('reject takes a reason of at most 500 characters', () => {
    expect(rejectJoinRequestBodySchema.parse({ reason: '  no  ', expectedVersion: 1 }).reason).toBe('no');
    expect(rejectJoinRequestBodySchema.safeParse({ reason: 'x'.repeat(501), expectedVersion: 1 }).success).toBe(false);
  });

  it('withdraw takes the version', () => {
    expect(withdrawJoinRequestBodySchema.parse({ expectedVersion: 4 })).toEqual({ expectedVersion: 4 });
    expect(withdrawJoinRequestBodySchema.safeParse({ expectedVersion: 0 }).success).toBe(false);
  });
});

describe('the registration-conflict policy schemas', () => {
  it('input: no name and no tax ID, strict', () => {
    const input = {
      salesChannelId: null,
      taxIdScope: 'per-tree-root',
      match: 'one',
      target: { organizationId: TARGET, isRoot: true, status: 'active' },
    };
    expect(RegistrationConflictInputSchema.parse(input)).toEqual(input);
    expect(RegistrationConflictInputSchema.safeParse({ ...input, target: { ...input.target, name: 'Acme' } }).success).toBe(false);
    expect(RegistrationConflictInputSchema.safeParse({ ...input, match: 'none' }).success).toBe(false);
  });

  it('verdict: refuse or join_request, nothing else', () => {
    expect(RegistrationConflictVerdictSchema.parse({ decision: 'join_request' })).toEqual({ decision: 'join_request' });
    expect(RegistrationConflictVerdictSchema.safeParse({ decision: 'merge' }).success).toBe(false);
    expect(RegistrationConflictVerdictSchema.safeParse({ decision: 'refuse', extra: 1 }).success).toBe(false);
  });

  it('the point is a fail-closed chain owned by organizations, with no reason codes', () => {
    expect(REGISTRATION_CONFLICT_POLICY_POINT.id).toBe('organizations.registrationConflict');
    expect(REGISTRATION_CONFLICT_POLICY_POINT.combiner).toBe('chain');
    expect(REGISTRATION_CONFLICT_POLICY_POINT.verdict).toBe(RegistrationConflictVerdictSchema);
    expect(REGISTRATION_CONFLICT_POLICY_POINT.input).toBe(RegistrationConflictInputSchema);
    expect(toPolicyPointDeclaration(REGISTRATION_CONFLICT_POLICY_POINT)).toEqual({
      id: 'organizations.registrationConflict',
      combiner: 'chain',
      budgetMs: 500,
      onFailure: 'refuse',
      defaultReasonCodes: [],
    });
  });
});

describe('the list envelopes and queries (WP-5, WP-6)', () => {
  it('the registrant reply is one view or null', () => {
    expect(registrantJoinRequestResponseSchema.parse({ data: null }).data).toBeNull();
    const own = {
      id: ID,
      state: 'pending',
      requestedTaxId: 'PL5260001246',
      requestedName: null,
      note: null,
      createdAt: AT,
      expiresAt: AT,
      decidedAt: null,
      rejectionReason: null,
      version: 1,
    };
    expect(registrantJoinRequestResponseSchema.parse({ data: own }).data?.state).toBe('pending');
  });

  it('the company query defaults to pending, page 1 of 20, and coerces the query string', () => {
    expect(companyJoinRequestListQuerySchema.parse({})).toEqual({ state: 'pending', page: 1, pageSize: 20 });
    expect(companyJoinRequestListQuerySchema.parse({ state: 'decided', page: '2', pageSize: '50' })).toEqual({
      state: 'decided',
      page: 2,
      pageSize: 50,
    });
    expect(() => companyJoinRequestListQuerySchema.parse({ state: 'approved' })).toThrow();
    expect(() => companyJoinRequestListQuerySchema.parse({ pageSize: '101' })).toThrow();
  });

  it('the company list is a page of company views', () => {
    const parsed = companyJoinRequestListResponseSchema.parse({ data: [companyView], meta: { page: 1, pageSize: 20, total: 1 } });
    expect(parsed.data).toHaveLength(1);
  });

  it('the admin query defaults to pending, oldest first, and takes routing and an Organization', () => {
    expect(adminJoinRequestListQuerySchema.parse({})).toEqual({ state: 'pending', sort: 'createdAt', page: 1, pageSize: 20 });
    expect(
      adminJoinRequestListQuerySchema.parse({ state: 'decided', routing: 'operator', organizationId: TARGET, sort: '-createdAt' }),
    ).toMatchObject({ state: 'decided', routing: 'operator', organizationId: TARGET, sort: '-createdAt' });
    expect(adminJoinRequestListQuerySchema.parse({ state: 'all' }).state).toBe('all');
    expect(() => adminJoinRequestListQuerySchema.parse({ organizationId: 'nope' })).toThrow();
    expect(() => adminJoinRequestListQuerySchema.parse({ sort: 'name' })).toThrow();
  });

  it('the admin list is a page of admin views', () => {
    const item = {
      ...companyView,
      organization: { id: TARGET, name: 'Acme', status: 'active' },
      routing: 'operator',
      operatorReason: 'setting',
      origin: 'registration',
      salesChannelId: null,
    };
    expect(adminJoinRequestListResponseSchema.parse({ data: [item], meta: { page: 1, pageSize: 20, total: 1 } }).meta.total).toBe(1);
  });
});

describe('the members list (WP-5, storefront-api.md §3)', () => {
  it('carries an optional pendingJoinRequestCount beside the members', () => {
    expect(organizationMemberListResponseSchema.parse({ data: [] }).pendingJoinRequestCount).toBeUndefined();
    expect(organizationMemberListResponseSchema.parse({ data: [], pendingJoinRequestCount: 3 }).pendingJoinRequestCount).toBe(3);
    expect(() => organizationMemberListResponseSchema.parse({ data: [], pendingJoinRequestCount: -1 })).toThrow();
  });
});
