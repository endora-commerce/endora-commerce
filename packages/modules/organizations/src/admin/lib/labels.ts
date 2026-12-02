import { defineEnumLabels } from '@endora-commerce/admin-kit/lib';

/**
 * The moderation policy's enum labels (`specs/188-policy-points/` FR-040), each
 * value through one key of this module's bundle (`specs/conventions/module-i18n.md`):
 * a value the map does not know renders as itself, never as a key.
 */

/** Why an evaluation ran. */
export const moderationTriggerLabels = defineEnumLabels({
  registered: 'moderation.policy.trigger.registered',
  registry_lookup_resolved: 'moderation.policy.trigger.registry_lookup_resolved',
});

/** What the policy decided. There is no rejection. */
export const moderationVerdictLabels = defineEnumLabels({
  approve: 'moderation.policy.verdict.approve',
  hold: 'moderation.policy.verdict.hold',
});

/** How a contributed rule failed; each failure held the Organization. */
export const policyFailureKindLabels = defineEnumLabels({
  threw: 'moderation.policy.failure.threw',
  timeout: 'moderation.policy.failure.timeout',
  'invalid-verdict': 'moderation.policy.failure.invalid_verdict',
  'write-attempt': 'moderation.policy.failure.write_attempt',
});
