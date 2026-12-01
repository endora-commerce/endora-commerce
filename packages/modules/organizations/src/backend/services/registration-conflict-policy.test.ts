import { describe, expect, it } from 'vitest';
import {
  REGISTRATION_CONFLICT_POLICY_POINT as POINT,
  type RegistrationConflictInput,
  type RegistrationConflictVerdict,
} from '@endora-commerce/contracts';
import { evaluatePolicyPointForTest, type TestParticipant } from '@endora-commerce/test-kit/policies';
import {
  decideRegistrationConflict,
  registrationConflictDefault,
  validateRegistrationConflict,
} from './registration-conflict-policy.js';

/**
 * `specs/191-membership-join-requests/` T029 (FR-020 – FR-023,
 * `contracts/registration-conflict-policy.md` §4, §7): the point's default is
 * the setting, read per call, `refuse` when unset or unreadable; whatever goes
 * wrong in the chain reads as `refuse`; an ambiguous match is never a join
 * request.
 */

const TARGET = '7b0c3f5e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const one: RegistrationConflictInput = {
  salesChannelId: null,
  taxIdScope: 'global',
  match: 'one',
  target: { organizationId: TARGET, isRoot: true, status: 'active' },
};
const ambiguous: RegistrationConflictInput = { ...one, taxIdScope: 'per-tree-root', match: 'ambiguous', target: null };

function participant(
  decide: (input: RegistrationConflictInput, previous: RegistrationConflictVerdict) => unknown,
): TestParticipant<RegistrationConflictInput, RegistrationConflictVerdict> {
  return {
    moduleId: 'acme_wholesale',
    declaration: {
      point: POINT.id,
      id: 'one-channel-only',
      reasonCodes: [],
      reason: 'Offers a join request on the wholesale channel only; every other channel refuses.',
    },
    decide: ((input: RegistrationConflictInput, previous: RegistrationConflictVerdict) => decide(input, previous)) as never,
  };
}

/** The owner's composition, as `index.ts` binds it, with a setting reader and optional participants. */
function decide(
  input: RegistrationConflictInput,
  setting: () => Promise<unknown>,
  participants: readonly TestParticipant<RegistrationConflictInput, RegistrationConflictVerdict>[] = [],
) {
  return decideRegistrationConflict(
    {
      evaluate: (i) =>
        evaluatePolicyPointForTest(
          POINT,
          { default: registrationConflictDefault(setting), validate: validateRegistrationConflict, participants },
          i,
        ),
    },
    input,
  );
}

describe('the default participant', () => {
  it('answers refuse on a fresh settings store (SC-001)', async () => {
    expect(await registrationConflictDefault(async () => undefined)()).toEqual({ decision: 'refuse' });
    expect(await registrationConflictDefault(async () => null)()).toEqual({ decision: 'refuse' });
    expect(await decide(one, async () => undefined)).toBe('refuse');
  });

  it('answers join_request from the setting', async () => {
    expect(await registrationConflictDefault(async () => 'join_request')()).toEqual({ decision: 'join_request' });
    expect(await decide(one, async () => 'join_request')).toBe('join_request');
  });

  it('reads a value outside the enum, or a setting it cannot read, as refuse', async () => {
    expect(await registrationConflictDefault(async () => 'merge')()).toEqual({ decision: 'refuse' });
    expect(
      await registrationConflictDefault(async () => {
        throw new Error('settings down');
      })(),
    ).toEqual({ decision: 'refuse' });
  });

  it('reads the setting per call, with no cache of its own', async () => {
    let value = 'refuse';
    const rule = registrationConflictDefault(async () => value);
    expect(await rule()).toEqual({ decision: 'refuse' });
    value = 'join_request';
    expect(await rule()).toEqual({ decision: 'join_request' });
  });
});

describe('the owner validation', () => {
  it('refuses a join request on an ambiguous match or without a target, whatever the chain answered', () => {
    expect(validateRegistrationConflict({ decision: 'join_request' }, ambiguous)).toMatch(/ambiguous/);
    expect(validateRegistrationConflict({ decision: 'join_request' }, { ...one, target: null })).toMatch(/target/);
    expect(validateRegistrationConflict({ decision: 'refuse' }, ambiguous)).toBeUndefined();
    expect(validateRegistrationConflict({ decision: 'join_request' }, one)).toBeUndefined();
  });

  it('lets a join request on a target that is not active stand: it routes to the operator (FR-045)', async () => {
    const blocked = { ...one, target: { organizationId: TARGET, isRoot: true, status: 'blocked' as const } };
    expect(await decide(blocked, async () => 'join_request')).toBe('join_request');
  });

  it('ambiguous with a chain answering join_request → refuse', async () => {
    expect(await decide(ambiguous, async () => 'join_request')).toBe('refuse');
    expect(await decide(ambiguous, async () => 'refuse', [participant(() => ({ decision: 'join_request' }))])).toBe('refuse');
  });
});

describe('a failing participant fails closed', () => {
  it('one that throws → refuse', async () => {
    const throwing = participant(() => {
      throw new Error('ERP unreachable');
    });
    expect(await decide(one, async () => 'join_request', [throwing])).toBe('refuse');
  });

  it('one that overruns its budget → refuse', async () => {
    const slow = participant(() => new Promise(() => undefined));
    expect(await decide(one, async () => 'join_request', [slow])).toBe('refuse');
  });

  it('one that answers outside the schema → refuse', async () => {
    expect(await decide(one, async () => 'join_request', [participant(() => ({ decision: 'merge' }))])).toBe('refuse');
    expect(await decide(one, async () => 'join_request', [participant(() => ({ decision: 'join_request', extra: 1 }))])).toBe('refuse');
  });

  it('a participant refining previous is heard', async () => {
    const onlyWholesale = participant((input, previous) =>
      input.salesChannelId === null ? { decision: 'refuse' } : previous,
    );
    expect(await decide(one, async () => 'join_request', [onlyWholesale])).toBe('refuse');
    const onChannel = { ...one, salesChannelId: '2c1e5b0a-9d8f-4e7a-b6c5-d4e3f2a1b0c9' };
    expect(await decide(onChannel, async () => 'join_request', [onlyWholesale])).toBe('join_request');
  });
});
