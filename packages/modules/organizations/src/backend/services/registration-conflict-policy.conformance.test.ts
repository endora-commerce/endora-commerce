import { describe, expect, it } from 'vitest';
import {
  REGISTRATION_CONFLICT_POLICY_POINT as POINT,
  type RegistrationConflictInput,
  type RegistrationConflictVerdict,
} from '@endora-commerce/contracts';
import { expectPolicyParticipantConformance, type TestParticipant } from '@endora-commerce/test-kit/policies';

/**
 * `specs/191-membership-join-requests/` T030 (SC-007,
 * `contracts/registration-conflict-policy.md` §7): a contributed participant —
 * here a wholesale overlay that refuses on every channel but one — passes 188's
 * conformance helper against the owner's real ref, with and without it.
 */

const WHOLESALE = '2c1e5b0a-9d8f-4e7a-b6c5-d4e3f2a1b0c9';
const RETAIL = '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a';
const input = (salesChannelId: string | null): RegistrationConflictInput => ({
  salesChannelId,
  taxIdScope: 'global',
  match: 'one',
  target: { organizationId: '7b0c3f5e-1a2b-4c3d-8e9f-0a1b2c3d4e5f', isRoot: true, status: 'active' },
});

const wholesaleOnly: TestParticipant<RegistrationConflictInput, RegistrationConflictVerdict> = {
  moduleId: 'acme_wholesale',
  declaration: {
    point: POINT.id,
    id: 'wholesale-channel-only',
    reasonCodes: [],
    reason: 'Offers a join request on the wholesale channel only; every other channel refuses it.',
  },
  decide: ((i: RegistrationConflictInput, previous: RegistrationConflictVerdict): RegistrationConflictVerdict =>
    i.salesChannelId === WHOLESALE ? previous : { decision: 'refuse' }) as never,
};

describe('organizations.registrationConflict — a contributed participant', () => {
  it('conforms, and refuses for every channel but one', async () => {
    const both: RegistrationConflictVerdict[] = [{ decision: 'join_request' }, { decision: 'refuse' }];
    const results = await expectPolicyParticipantConformance(POINT, wholesaleOnly, [
      { name: 'the wholesale channel', input: input(WHOLESALE), defaultVerdicts: both },
      { name: 'the retail channel', input: input(RETAIL), defaultVerdicts: both, previous: [{ decision: 'join_request' }] },
    ]);
    expect(results).toEqual([
      { name: 'the wholesale channel', without: { decision: 'join_request' }, with: { decision: 'join_request' } },
      { name: 'the retail channel', without: { decision: 'join_request' }, with: { decision: 'refuse' } },
    ]);
  });
});
