import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ORGANIZATION_POLICY_POINTS,
  type CustomerAccountReadPort,
  type EmailMailerPort,
  type OrganizationModerationDecision,
  type OrganizationModerationInput,
  type OrganizationModerationVerdict,
  type PolicyOutcome,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import type { PolicyEvaluator } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { evaluatePolicyPointForTest, expectCommutativeCombine } from '@endora-commerce/test-kit/policies';
import type { Organization, OrganizationStatus } from '../entities/organization.entity.js';
import { OrganizationModerationService } from './organization-moderation-service.js';
import { moderationDefaultRule, validateModerationDecision } from './organization-moderation-policy.js';

/**
 * `specs/188-policy-points/` T039 (FR-031, FR-032, FR-035) — the default rule
 * the moderation setting became, and the reactor that evaluates the
 * `organizations.moderation` point and hands the decision to
 * `organization.moderation.record_evaluation`.
 */

const point = ORGANIZATION_POLICY_POINTS.moderation;
const ORG = '00000000-0000-4000-8000-000000188201';
const CHANNEL = '00000000-0000-4000-8000-000000188202';
const ADMIN_ROLE = '00000000-0000-4000-8000-000000188203';

describe('the default rule (188 T039, FR-032)', () => {
  it('maps auto to approve, manual to hold, and an unreadable setting to its own hold', async () => {
    expect(await moderationDefaultRule(async () => 'auto')()).toEqual({ verdict: 'approve', reasonCode: 'mode_auto' });
    expect(await moderationDefaultRule(async () => 'manual')()).toEqual({ verdict: 'hold', reasonCode: 'mode_manual' });
    expect(await moderationDefaultRule(async () => null)()).toEqual({ verdict: 'hold', reasonCode: 'default_unreadable' });
    expect(
      await moderationDefaultRule(async () => {
        throw new Error('settings unreachable');
      })(),
    ).toEqual({ verdict: 'hold', reasonCode: 'default_unreadable' });
  });

  it('refuses a decision without a reason', () => {
    expect(validateModerationDecision({ verdict: 'hold', reasons: [] })).toMatch(/at least one reason/);
    expect(
      validateModerationDecision({
        verdict: 'hold',
        reasons: [{ moduleId: 'organizations', participantId: 'default', code: 'mode_manual', codeOwner: 'organizations' }],
      }),
    ).toBeUndefined();
  });
});

describe('combine is order-independent over sample sets (188 T038, FR-008)', () => {
  const outcome = (moduleId: string, verdict: 'approve' | 'hold', reasonCode: string, substituted = false): PolicyOutcome<OrganizationModerationVerdict> => ({
    moduleId,
    participantId: 'rule',
    verdict: { verdict, reasonCode },
    substituted,
  });

  it('every permutation of small sets, and seeded shuffles of a large one, give one decision', () => {
    expectCommutativeCombine(point, [
      [outcome('organizations', 'approve', 'mode_auto')],
      [outcome('acme', 'approve', 'registry_validated'), outcome('organizations', 'approve', 'mode_auto')],
      [outcome('acme', 'hold', 'participant_failed', true), outcome('beta', 'approve', 'ok'), outcome('organizations', 'approve', 'mode_auto')],
      [outcome('acme', 'hold', 'a'), outcome('beta', 'hold', 'b'), outcome('gamma', 'approve', 'c'), outcome('organizations', 'hold', 'mode_manual')],
      Array.from({ length: 9 }, (_, i) => outcome(`m${i}`, i % 3 === 0 ? 'hold' : 'approve', `code_${i}`, i === 4)),
    ]);
  });
});

interface ReactorHarnessOptions {
  readonly org?: Partial<Organization> | null;
  readonly status?: OrganizationStatus;
  readonly mode?: 'auto' | 'manual';
  readonly members?: ReadonlyArray<{ email: string; organizationRoleId: string | null }>;
  readonly channels?: readonly string[];
  /** Contributed rules beside the default; `present` false means their module is switched off. */
  readonly contributed?: readonly ('approve' | 'hold')[];
  readonly contributedPresent?: boolean;
}

function reactor(options: ReactorHarnessOptions = {}) {
  const org =
    options.org === null
      ? null
      : ({
          id: ORG,
          version: 5,
          status: options.status ?? 'pending_verification',
          isPersonal: false,
          taxId: 'PL5260001246',
          registeredAddress: { street: 'x', city: 'y', postalCode: '00-001', country: 'PL' },
          vatValidationOutcome: 'validated',
          vatValidationProvider: 'mf_pl',
          deletedAt: null,
          ...options.org,
        } as unknown as Organization);
  const em = {
    async findOne(_entity: unknown, where: { id?: string; organizationId?: string }) {
      if (where.organizationId === ORG) return { id: ADMIN_ROLE };
      return org && where.id === ORG ? org : null;
    },
  };
  const evaluated: OrganizationModerationInput[] = [];
  const policy: PolicyEvaluator<OrganizationModerationInput, OrganizationModerationDecision> = {
    pointId: point.id,
    evaluate: async (input) => {
      evaluated.push(input);
      return evaluatePolicyPointForTest(
        point,
        {
          default: moderationDefaultRule(async () => options.mode ?? 'manual'),
          participants: (options.contributed ?? []).map((verdict, index) => ({
            moduleId: `contributor_${index}`,
            declaration: { point: point.id, id: 'rule', reasonCodes: [`rule_${verdict}`], reason: 'A unit-test rule.' },
            decide: () => ({ verdict, reasonCode: `rule_${verdict}` }),
          })),
          ...(options.contributedPresent === false ? { isPresent: (moduleId: string) => !moduleId.startsWith('contributor_') } : {}),
        },
        input,
      );
    },
  };
  const commands: Array<Command<unknown>> = [];
  const service = new OrganizationModerationService(
    () => em as unknown as EntityManager,
    {
      run: async <T>(command: Command<T>): Promise<T> => {
        commands.push(command as Command<unknown>);
        return { applied: true, evaluationId: 'row' } as T;
      },
    },
    { async send() { return { status: 'sent' }; } } as unknown as EmailMailerPort,
    {
      async listByOrganization() {
        return options.members ?? [
          { email: 'member@other.example', organizationRoleId: null },
          { email: 'Owner@Acme.EXAMPLE', organizationRoleId: ADMIN_ROLE },
        ];
      },
    } as unknown as CustomerAccountReadPort,
    {
      policy: () => policy,
      registrationChannelIds: async () => [...(options.channels ?? [CHANNEL])],
    },
  );
  /** What each Command run writes: it runs over a fake transaction that holds the row it creates. */
  const recorded = async (): Promise<Array<Record<string, unknown>>> => {
    const rows: Array<Record<string, unknown>> = [];
    for (const command of commands) {
      expect(command.action).toBe('organization.moderation.record_evaluation');
      const tx = {
        findOne: em.findOne,
        create: (_entity: unknown, data: Record<string, unknown>) => ({ id: 'row', ...data }),
        persist: (row: Record<string, unknown>) => rows.push(row),
        flush: async () => undefined,
      };
      await command.run({
        em: tx as unknown as EntityManager,
        actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' },
        run: async () => undefined as never,
      });
    }
    return rows;
  };
  const run = (trigger: 'registered' | 'registry_lookup_resolved' = 'registered') =>
    withSystemScope('organizations unit test: evaluate the moderation policy', () => service.evaluateModeration(ORG, trigger));
  return { run, evaluated, commands, recorded };
}

describe('the moderation reactor (188 T039, FR-031, FR-035)', () => {
  it('builds the input from the organization, its channel, its lookup and its administrator e-mail domain', async () => {
    const h = reactor();
    await h.run();
    expect(h.evaluated).toEqual([
      {
        trigger: 'registered',
        organization: { id: ORG, isPersonal: false, country: 'PL', taxId: 'PL5260001246', salesChannelId: CHANNEL },
        registryLookup: { outcome: 'validated', provider: 'mf_pl' },
        firstAccountEmailDomain: 'acme.example',
      },
    ]);
  });

  it('records the decision with the version it read, the trigger and a codes-only digest', async () => {
    const h = reactor({ mode: 'auto' });
    await h.run('registered');
    expect(h.commands).toHaveLength(1);
    const [recorded] = await h.recorded();
    expect(recorded).toMatchObject({
      organizationId: ORG,
      organizationVersion: 5,
      trigger: 'registered',
      verdict: 'approve',
      reasons: [{ moduleId: 'organizations', participantId: 'default', code: 'mode_auto', codeOwner: 'organizations' }],
      inputDigest: { country: 'PL', registryLookupOutcome: 'validated', registryProvider: 'mf_pl', isPersonal: false },
    });
    expect(JSON.stringify(recorded!['inputDigest'])).not.toMatch(/PL5260001246|acme/);
  });

  it('holds under manual, and reads no domain and no channel it does not have', async () => {
    const h = reactor({ members: [], channels: [] });
    await h.run();
    expect(h.evaluated[0]).toMatchObject({ firstAccountEmailDomain: null, organization: { salesChannelId: null } });
    expect((await h.recorded())[0]).toMatchObject({ verdict: 'hold', reasons: [expect.objectContaining({ code: 'mode_manual' })] });
  });

  it('skips a missing organization and one that is not pending, evaluating nothing', async () => {
    for (const h of [reactor({ org: null }), reactor({ status: 'active' }), reactor({ status: 'rejected' })]) {
      expect(await h.run()).toBeNull();
      expect(h.evaluated).toEqual([]);
      expect(h.commands).toEqual([]);
    }
  });
});

/**
 * FR-045 — with no contributed rule nothing changes, and before WP-B a
 * resolved registry lookup never approved anything. So the resolved-lookup
 * trigger records and applies a decision only when a contributed rule took
 * part; the default rule alone (the moderation setting) is not re-applied.
 */
describe('the resolved-lookup trigger needs a contributed rule (188 T057, FR-036, FR-045)', () => {
  it('with only the default rule, under auto, records nothing and approves nothing', async () => {
    const h = reactor({ mode: 'auto' });
    expect(await h.run('registry_lookup_resolved')).toBeNull();
    expect(h.commands).toEqual([]);
  });

  it('with every contributed rule switched off, records nothing (XVII)', async () => {
    const h = reactor({ mode: 'auto', contributed: ['approve'], contributedPresent: false });
    expect(await h.run('registry_lookup_resolved')).toBeNull();
    expect(h.commands).toEqual([]);
  });

  it('with a contributed rule taking part, records the re-evaluation', async () => {
    const h = reactor({ mode: 'auto', contributed: ['approve'] });
    await h.run('registry_lookup_resolved');
    expect(h.commands).toHaveLength(1);
    expect((await h.recorded())[0]).toMatchObject({ trigger: 'registry_lookup_resolved', verdict: 'approve' });
  });

  it('the registration trigger still records the default rule alone', async () => {
    const h = reactor({ mode: 'auto' });
    await h.run('registered');
    expect(h.commands).toHaveLength(1);
  });
});
