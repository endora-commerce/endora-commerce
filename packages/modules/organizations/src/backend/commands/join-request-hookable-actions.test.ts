import { describe, expect, it } from 'vitest';
import { ORGANIZATION_HOOKABLE_ACTIONS as ORG, type OrganizationJoinRequestView } from '@endora-commerce/contracts';
import { expectHookableCommand } from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../../manifest.js';
import { makeApproveJoinRequestCommand } from './join-request-approve.command.js';
import { makeCreateJoinRequestCommand } from './join-request-create.command.js';
import type { JoinRequestOutcome } from './join-request-support.js';
import {
  makeExpireJoinRequestCommand,
  makeRejectJoinRequestCommand,
  makeSubmitJoinRequestCommand,
  makeWithdrawJoinRequestCommand,
} from './join-request-transitions.command.js';

/**
 * `specs/191-membership-join-requests/` T037 — each join-request Command is
 * held to its ref with `expectHookableCommand`: its action and object type,
 * hook data for each phase and list-1 outbox data with no note, name or
 * reason. The runs over a database are
 * `backend/test/integration/organizations/join-requests.test.ts`.
 */
const TARGET = '00000000-0000-4000-8000-000000191a01';
const BRANCH = '00000000-0000-4000-8000-000000191a02';
const REQUEST = '00000000-0000-4000-8000-000000191a03';
const ACCOUNT = '00000000-0000-4000-8000-000000191a04';
const ROLE = '00000000-0000-4000-8000-000000191a05';
const SENTINELS = ['S191-NOTE', 'S191-NAME', 'S191-REASON'];

function outcome(overrides: Partial<OrganizationJoinRequestView> = {}): JoinRequestOutcome {
  return {
    salesChannelId: null,
    view: {
      id: REQUEST,
      organizationId: TARGET,
      customerAccountId: ACCOUNT,
      state: 'pending',
      origin: 'registration',
      routing: 'organization_administrators',
      operatorReason: null,
      requestedName: 'S191-NAME',
      note: 'S191-NOTE',
      decidedAt: null,
      decidedByKind: null,
      rejectionReason: 'S191-REASON',
      placementOrganizationId: null,
      grantedOrganizationRoleId: null,
      submittedAt: null,
      expiresAt: '2026-12-15T00:00:00.000Z',
      version: 2,
      createdAt: '2026-12-01T00:00:00.000Z',
      ...overrides,
    },
  };
}

const unused = new Proxy({}, { get: () => () => Promise.reject(new Error('not run here')) }) as never;

describe('the join-request Commands are hookable (191 T037)', () => {
  it('the manifest declares the six refs', () => {
    for (const ref of [ORG.joinRequestCreate, ORG.joinRequestSubmit, ORG.joinRequestApprove, ORG.joinRequestReject, ORG.joinRequestWithdraw, ORG.joinRequestExpire]) {
      expect(manifest.hookableActions).toContainEqual({ action: ref.action, objectType: ref.objectType, phases: [...ref.phases] });
    }
  });

  it.each([
    ['create', () => makeCreateJoinRequestCommand(unused, { account: { id: ACCOUNT } as never, organizationId: TARGET }), ORG.joinRequestCreate],
    ['submit', () => makeSubmitJoinRequestCommand(unused, { requestId: REQUEST }), ORG.joinRequestSubmit],
    ['reject', () => makeRejectJoinRequestCommand({ requestId: REQUEST }), ORG.joinRequestReject],
    ['withdraw', () => makeWithdrawJoinRequestCommand({ requestId: REQUEST }), ORG.joinRequestWithdraw],
    ['expire', () => makeExpireJoinRequestCommand({ requestId: REQUEST }), ORG.joinRequestExpire],
  ])('%s is held to its ref', (_name, build, ref) => {
    expectHookableCommand(build(), ref, { result: outcome(), sentinels: SENTINELS });
  });

  it('approve carries the placement in the hook data and the outbox, the target staying organizationId', () => {
    const command = makeApproveJoinRequestCommand(unused, { requestId: REQUEST, placementOrganizationId: BRANCH });
    const approved = outcome({ state: 'approved', placementOrganizationId: BRANCH, grantedOrganizationRoleId: ROLE });
    expectHookableCommand(command, ORG.joinRequestApprove, { result: approved, sentinels: SENTINELS });
    expect(command.hookData?.(approved)).toMatchObject({ placementOrganizationId: BRANCH, placementIsTarget: false, grantedOrganizationRoleId: ROLE });
    expect(command.outboxData?.(approved)).toMatchObject({ organizationId: TARGET, placementOrganizationId: BRANCH });
    expect(command.event?.(approved)?.payload).toMatchObject({ outcome: 'approved', placementOrganizationId: BRANCH });
  });
});
