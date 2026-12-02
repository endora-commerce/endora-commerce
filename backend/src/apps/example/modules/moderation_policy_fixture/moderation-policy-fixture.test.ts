import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ORGANIZATION_POLICY_POINTS,
  type OrganizationModerationInput,
  type OrganizationModerationVerdict,
} from '@endora-commerce/contracts';
import { expectPolicyParticipantConformance, type ConformanceCase } from '@endora-commerce/test-kit/policies';
import { decideDomains, decideRegistry } from './backend.js';
import { MODERATION_POLICY_FIXTURE_DOMAINS, manifest } from './manifest.js';

/**
 * `specs/188-policy-points/` T055 (FR-018, SC-006) — the worked example a
 * contributor copies: each rule run against `organizations`' real ref, its
 * schemas and its `combine`, with and without the rule, under both default
 * verdicts, with the module's own bundles. A change to the owner's combiner or
 * schemas fails here.
 */

const point = ORGANIZATION_POLICY_POINTS.moderation;
const bundle = (language: 'en' | 'pl'): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`./i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;
const bundles = { en: bundle('en'), pl: bundle('pl') };

/** The manifest's own entry, so the test runs what the composition declares. */
const declaration = (id: 'registry' | 'domains') => manifest.policyContributions!.find((contribution) => contribution.id === id)!;

const input = (domain: string | null, outcome: OrganizationModerationInput['registryLookup']['outcome'] = null): OrganizationModerationInput => ({
  trigger: 'registered',
  organization: { id: '00000000-0000-4000-8000-000000188501', isPersonal: false, country: 'PL', taxId: 'PL5260001246', salesChannelId: null },
  registryLookup: { outcome, provider: outcome === null ? null : 'mf_pl' },
  firstAccountEmailDomain: domain,
});

const AUTO: OrganizationModerationVerdict = { verdict: 'approve', reasonCode: 'mode_auto' };
const MANUAL: OrganizationModerationVerdict = { verdict: 'hold', reasonCode: 'mode_manual' };
const both = (name: string, value: OrganizationModerationInput): ConformanceCase<OrganizationModerationInput, OrganizationModerationVerdict> => ({
  name,
  input: value,
  defaultVerdicts: [AUTO, MANUAL],
});

describe('moderation_policy_fixture conforms to organizations.moderation (188 T055)', () => {
  it('registry: approves a validated marked registration, holds any other, has no objection otherwise', async () => {
    const results = await expectPolicyParticipantConformance(
      point,
      { moduleId: 'moderation_policy_fixture', declaration: declaration('registry'), decide: decideRegistry },
      [
        both('validated', input(MODERATION_POLICY_FIXTURE_DOMAINS.REGISTRY, 'validated')),
        both('failed', input(MODERATION_POLICY_FIXTURE_DOMAINS.REGISTRY, 'failed')),
        both('unmarked', input('example.test', 'failed')),
      ],
      { bundles },
    );
    const byName = Object.fromEntries(results.map((result) => [result.name, result]));
    // With the default at `auto`, the first verdict each case supplies.
    expect(byName['validated']!.with.verdict).toBe('approve');
    expect(byName['validated']!.with.reasons.map((reason) => reason.code)).toEqual(['registry_validated', 'mode_auto']);
    expect(byName['failed']!.with).toEqual({
      verdict: 'hold',
      reasons: [{ moduleId: 'moderation_policy_fixture', participantId: 'registry', code: 'registry_not_validated', codeOwner: 'moderation_policy_fixture' }],
    });
    // No objection: the decision is the default rule's, with one more approving reason.
    expect(byName['unmarked']!.with.verdict).toBe(byName['unmarked']!.without.verdict);
  });

  it('domains: a listed domain holds, and its approve never overrides the default hold', async () => {
    const [listed, unmarked] = await expectPolicyParticipantConformance(
      point,
      { moduleId: 'moderation_policy_fixture', declaration: declaration('domains'), decide: decideDomains },
      [both('listed', input(MODERATION_POLICY_FIXTURE_DOMAINS.HOLD)), both('unmarked', input('example.test'))],
      { bundles },
    );
    expect(listed!.with.verdict).toBe('hold');
    expect(listed!.with.reasons.map((reason) => reason.code)).toEqual(['domain_listed']);
    expect(unmarked!.with.verdict).toBe(unmarked!.without.verdict);
  });

  it('the conformance helper refuses the marker domains that fail on purpose', async () => {
    await expect(
      expectPolicyParticipantConformance(
        point,
        { moduleId: 'moderation_policy_fixture', declaration: declaration('domains'), decide: decideDomains },
        [both('throws', input(MODERATION_POLICY_FIXTURE_DOMAINS.THROW))],
      ),
    ).rejects.toThrow(/participant failed \(threw\)/);
  });
});
