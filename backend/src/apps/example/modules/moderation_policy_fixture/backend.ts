import {
  ORGANIZATION_POLICY_POINTS,
  type OrganizationModerationInput,
  type OrganizationModerationVerdict,
} from '@endora-commerce/contracts';
import type { ModuleContext, PolicyParticipantContext } from '@endora-commerce/platform/kernel';
import { MODERATION_POLICY_FIXTURE_DOMAINS } from './manifest.js';

/**
 * The moderation policy fixture's composition (`specs/188-policy-points/`
 * T049, T055, T061) — the worked example `organizations`' documentation cites.
 *
 * Two rules on `organizations.moderation`, a `commutative` point: each decides
 * from the input alone, returns `approve` or `hold` with a code it declared in
 * the manifest, and writes nothing. Neither can reject, and an `approve` is
 * "no objection": the default rule's `hold` under the `manual` setting, or any
 * other rule's `hold`, wins over it.
 *
 * The decisions are exported so the conformance test runs exactly these.
 */

type Decide = (
  input: Readonly<OrganizationModerationInput>,
  ctx: PolicyParticipantContext,
) => OrganizationModerationVerdict | Promise<OrganizationModerationVerdict>;

const NO_OBJECTION: OrganizationModerationVerdict = { verdict: 'approve', reasonCode: 'no_objection' };

/** `registry` — for a marked registration, the registry lookup decides. */
export const decideRegistry: Decide = (input) => {
  if (input.firstAccountEmailDomain !== MODERATION_POLICY_FIXTURE_DOMAINS.REGISTRY) return NO_OBJECTION;
  return input.registryLookup.outcome === 'validated'
    ? { verdict: 'approve', reasonCode: 'registry_validated' }
    : { verdict: 'hold', reasonCode: 'registry_not_validated' };
};

/** `domains` — a listed domain holds; two marker domains fail on purpose. */
export const decideDomains: Decide = (input, ctx) => {
  switch (input.firstAccountEmailDomain) {
    case MODERATION_POLICY_FIXTURE_DOMAINS.HOLD:
      return { verdict: 'hold', reasonCode: 'domain_listed' };
    case MODERATION_POLICY_FIXTURE_DOMAINS.THROW:
      throw new Error('moderation_policy_fixture: the domain list is unavailable');
    case MODERATION_POLICY_FIXTURE_DOMAINS.SLOW:
      // Answers only once the budget is spent and the signal aborts, so the
      // evaluator has already substituted a hold and ignores this late result.
      return new Promise((resolve) => {
        ctx.signal.addEventListener('abort', () => resolve(NO_OBJECTION), { once: true });
      });
    default:
      return NO_OBJECTION;
  }
};

export function registerModule(ctx: ModuleContext): void {
  ctx.policyParticipants([
    { id: 'registry', point: ORGANIZATION_POLICY_POINTS.moderation, decide: decideRegistry },
    { id: 'domains', point: ORGANIZATION_POLICY_POINTS.moderation, decide: decideDomains },
  ]);
}
