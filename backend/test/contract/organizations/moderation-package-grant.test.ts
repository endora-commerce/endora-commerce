import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ORGANIZATION_POLICY_POINTS,
  moderationEvaluationListResponseSchema,
  toPolicyPointDeclaration,
  type CustomerAccountReadPort,
  type OrganizationModerationDecision,
  type OrganizationModerationInput,
  type OrganizationModerationVerdict,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { PolicyRegistry } from '@endora-commerce/platform/composition';
import { PackagePolicyParticipantNotGrantedError, type PolicyEvaluator, type PolicyParticipantEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { CustomerAccount, Organization } from '../../helpers/package-entities.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  evaluateOrganizationModeration,
  moderationDefaultRule,
  validateModerationDecision,
} from '../../../../packages/modules/organizations/src/backend/services/organization-moderation-policy.js';

/**
 * `specs/188-policy-points/` T070 (FR-013, FR-023, FR-025, D-295 item 5,
 * research R-25) — a third-party package's moderation rule, composed with
 * origin `package`.
 *
 * The repository holds no installed package, so the registry is sealed here
 * with the facts `composeModules` would derive for one — the module's origin
 * `package` and its installed package name — exactly as the composer hands
 * them to `PolicyRegistry.seal`. The evaluation then runs through the
 * organizations reactor on the composed platform, against PostgreSQL, and the
 * queue's read route answers what it recorded.
 *
 *  1. without a grant for `organizations.moderation`, composition refuses and
 *     names `policyParticipantGrants`;
 *  2. granted, a listed domain is held and the queue names the package's rule;
 *  3. its `approve` overrides neither the default rule's `mode_manual` hold nor
 *     another rule's hold;
 *  4. a throwing package rule holds with `participant_failed`, naming the package.
 */

const PACKAGE = 'acme_vendor_rules';
const PACKAGE_NAME = '@acme/endora-vendor-rules';
const OTHER = 'deployment_rules';
const LISTED = 'listed.vendor-rules.test';
const point = ORGANIZATION_POLICY_POINTS.moderation;
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as never;

type Decide = (input: Readonly<OrganizationModerationInput>) => OrganizationModerationVerdict;
const vendorRule: Decide = (input) =>
  input.firstAccountEmailDomain === LISTED ? { verdict: 'hold', reasonCode: 'domain_listed' } : { verdict: 'approve', reasonCode: 'no_objection' };

function sealed(options: {
  readonly mode: 'auto' | 'manual';
  readonly grant: boolean;
  readonly vendor?: Decide;
  readonly other?: Decide;
}): PolicyEvaluator<OrganizationModerationInput, OrganizationModerationDecision> {
  const registry = new PolicyRegistry({ log: silent });
  const evaluator = registry.definePoint('organizations', point, {
    default: moderationDefaultRule(async () => options.mode),
    validate: validateModerationDecision,
  });
  registry.registerParticipants(PACKAGE, [{ id: 'listed-domains', point, decide: options.vendor ?? vendorRule } as PolicyParticipantEntry]);
  if (options.other) registry.registerParticipants(OTHER, [{ id: 'review', point, decide: options.other } as PolicyParticipantEntry]);
  registry.seal(
    {
      policyPoints: [{ moduleId: 'organizations', ...toPolicyPointDeclaration(point) }],
      policyContributions: [
        { moduleId: PACKAGE, point: point.id, id: 'listed-domains', reasonCodes: ['domain_listed', 'no_objection'], reason: 'Holds a registration from a domain on the vendor list.' },
        ...(options.other
          ? [{ moduleId: OTHER, point: point.id, id: 'review', reasonCodes: ['manual_review'], reason: 'The deployment holds every registration for review.' }]
          : []),
      ],
      moduleDependencies: {},
      policyParticipantGrants: options.grant
        ? { [point.id]: [{ moduleId: PACKAGE, packageName: PACKAGE_NAME, reason: 'The vendor rule list is reviewed and pinned by this deployment.' }] }
        : {},
    },
    {
      origins: { organizations: 'core', [PACKAGE]: 'package', ...(options.other ? { [OTHER]: 'deployment' as const } : {}) },
      installedPackageNames: { [PACKAGE]: PACKAGE_NAME },
    },
  );
  return evaluator;
}

describe('a granted package rule on organizations.moderation (188 T070)', () => {
  let h: BackendServerHandle;
  let seq = 0;

  async function pending(domain: string): Promise<string> {
    const em = h.em().fork();
    const stamp = `${String(Date.now()).slice(-6)}${(seq++).toString().padStart(2, '0')}`;
    const organization = em.create(Organization, {
      name: `Package grant 188 ${stamp}`,
      taxId: `PL9${stamp}`,
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
    });
    await em.persist(organization).flush();
    await em
      .persist(
        em.create(CustomerAccount, {
          organizationId: organization.id,
          email: `package-grant-188-${stamp}@${domain}`,
          passwordHash: 'x'.repeat(60),
          firstName: 'Org',
          lastName: 'Admin',
          organizationRoleId: await predefinedRoleIdOf(em, organization.id, 'administrator'),
          emailVerifiedAt: new Date(),
        }),
      )
      .flush();
    return organization.id;
  }

  const evaluate = (organizationId: string, policy: PolicyEvaluator<OrganizationModerationInput, OrganizationModerationDecision>) =>
    withSystemScope('188 T070: evaluate the moderation policy', () =>
      evaluateOrganizationModeration(
        {
          policy: () => policy,
          registrationChannelIds: async () => [],
          emFactory: () => h.em().fork(),
          commandBus: h.container.resolve<CommandBus>('commandBus'),
          customerAccounts: h.container.resolve<CustomerAccountReadPort>('customerAccountReadPort'),
        },
        organizationId,
        'registered',
      ),
    );

  const queue = async (organizationId: string) => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/organizations/${organizationId}/moderation-evaluations`,
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(res.statusCode, res.body).toBe(200);
    return moderationEvaluationListResponseSchema.parse(res.json()).items;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('refuses composition without a grant, naming the declaration field', () => {
    expect(() => sealed({ mode: 'auto', grant: false })).toThrow(PackagePolicyParticipantNotGrantedError);
    expect(() => sealed({ mode: 'auto', grant: false })).toThrow(/policyParticipantGrants\['organizations\.moderation'\]/);
  });

  it('granted, holds a listed domain, and the queue names the package rule', async () => {
    const organizationId = await pending(LISTED);
    const result = await evaluate(organizationId, sealed({ mode: 'auto', grant: true }));
    expect(result).toEqual({ applied: true, evaluationId: expect.any(String) });
    expect((await h.em().fork().findOneOrFail(Organization, { id: organizationId })).status).toBe('pending_verification');

    const [latest] = await queue(organizationId);
    expect(latest).toMatchObject({ verdict: 'hold', trigger: 'registered', failed: [], skipped: [] });
    // The package ships its labels in its own bundle; none is installed here,
    // so the queue answers the code, never a placeholder (FR-041).
    expect(latest!.reasons).toEqual([{ code: 'domain_listed', label: 'domain_listed', moduleId: PACKAGE, participantId: 'listed-domains' }]);
  });

  it('its approve overrides neither the manual default hold nor another rule hold', async () => {
    const underManual = await pending('unlisted.vendor-rules.test');
    await evaluate(underManual, sealed({ mode: 'manual', grant: true }));
    const [manualRow] = await queue(underManual);
    expect(manualRow!.verdict).toBe('hold');
    expect(manualRow!.reasons.map((reason) => `${reason.moduleId}:${reason.code}`)).toEqual(['organizations:mode_manual']);

    const underOther = await pending('unlisted.vendor-rules.test');
    await evaluate(underOther, sealed({ mode: 'auto', grant: true, other: () => ({ verdict: 'hold', reasonCode: 'manual_review' }) }));
    const [otherRow] = await queue(underOther);
    expect(otherRow!.verdict).toBe('hold');
    expect(otherRow!.reasons.map((reason) => `${reason.moduleId}:${reason.code}`)).toEqual([`${OTHER}:manual_review`]);
  });

  it('a throwing package rule holds with participant_failed, naming the package', async () => {
    const organizationId = await pending('unlisted.vendor-rules.test');
    await evaluate(
      organizationId,
      sealed({
        mode: 'auto',
        grant: true,
        vendor: () => {
          throw new Error('vendor list unavailable');
        },
      }),
    );
    const [latest] = await queue(organizationId);
    expect(latest!.verdict).toBe('hold');
    expect(latest!.reasons).toEqual([
      expect.objectContaining({ code: 'participant_failed', moduleId: PACKAGE, participantId: 'listed-domains', label: 'A moderation rule failed' }),
    ]);
    expect(latest!.failed).toEqual([{ moduleId: PACKAGE, participantId: 'listed-domains', kind: 'threw' }]);
  });
});
