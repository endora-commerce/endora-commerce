// Example deployment — the moderation policy fixture (`specs/188-policy-points/`
// T049, T055, T061).
//
// It stands in for the deployment US3 is about: one that holds some
// registrations, or approves others for a reason of its own, by contributing
// rules to `organizations.moderation` rather than by editing `organizations`.
// The integration tests that compose it hold three properties: a contributed
// hold wins over every approve, a failing rule holds with `participant_failed`,
// and switched off its rules are skipped and listed as skipped (XVII).
//
// **It objects only to a marked registration.** `example` is the reference
// deployment many suites compose, so both rules answer `approve` with
// `no_objection` unless the first account's e-mail domain is one of the
// markers below — and an `approve` never overrides the default rule's `hold`,
// so with the setting at `manual` nothing else in the deployment can tell the
// module is there.

import { defineModuleManifest, defineModuleSettingsManifest } from '@endora-commerce/contracts';

export const MODERATION_POLICY_FIXTURE_SETTING_CODES = {
  ACTIVATION: 'moderation_policy_fixture.enabled',
} as const;

/** The e-mail domains the fixture's rules act on; any other domain gets `no_objection`. */
export const MODERATION_POLICY_FIXTURE_DOMAINS = {
  /** `domains` holds with `domain_listed`. */
  HOLD: 'hold.moderation-fixture.test',
  /** `domains` throws: the point substitutes a hold with `participant_failed`. */
  THROW: 'throw.moderation-fixture.test',
  /** `domains` never answers within the 5 s budget: a hold with `participant_failed`. */
  SLOW: 'slow.moderation-fixture.test',
  /** `registry` approves a `validated` lookup with `registry_validated`, and holds any other with `registry_not_validated`. */
  REGISTRY: 'registry.moderation-fixture.test',
} as const;

const settings = defineModuleSettingsManifest({
  moduleCode: 'moderation_policy_fixture',
  groups: [{ code: 'moderation_policy_fixture', name: 'Moderation policy fixture' }],
  settings: [
    {
      code: MODERATION_POLICY_FIXTURE_SETTING_CODES.ACTIVATION,
      name: 'Moderation policy fixture enabled',
      description:
        'Switches this example-deployment fixture on or off. It contributes two rules to the organization moderation policy that act only on registrations from its marker e-mail domains; switched off, both are skipped and listed as skipped on each evaluation.',
      groupCode: 'moderation_policy_fixture',
      valueType: 'boolean',
      defaultValue: true,
    },
  ],
});

export const manifest = defineModuleManifest({
  id: 'moderation_policy_fixture',
  name: 'Moderation policy fixture',
  description:
    'Example-deployment fixture: two rules contributed to the organization moderation policy, so the policy point has a contributor in this repository.',
  version: '1.0.0',
  // `settings` carries the activation control. A contribution is non-binding:
  // with `organizations` absent the participation is dropped at composition.
  dependencies: ['settings'],
  activation: { settingCode: MODERATION_POLICY_FIXTURE_SETTING_CODES.ACTIVATION, default: true },
  settings,
  i18n: { bundlesDir: 'i18n' },
  // Literals, so the divergence analysis reads each participation without running the manifest.
  policyContributions: [
    {
      point: 'organizations.moderation',
      id: 'registry',
      reasonCodes: ['no_objection', 'registry_validated', 'registry_not_validated'],
      reason:
        'For a marked registration, approves when the company registry confirmed the tax ID and holds when it did not; it has no objection to any other registration.',
    },
    {
      point: 'organizations.moderation',
      id: 'domains',
      reasonCodes: ['no_objection', 'domain_listed'],
      reason:
        'Holds a registration whose first account e-mail domain is on the fixture list, and fails on purpose for two marker domains so the substitute hold is shown; no objection otherwise.',
    },
  ],
});
