import { describe, expect, it } from 'vitest';
import { emptyDivergenceDeclaration, parseDivergenceDeclaration } from './divergence-declaration.js';

/**
 * `specs/188-policy-points/` T064 (FR-023, FR-024): a malformed
 * `policyParticipantGrants` entry is refused where every other shape is — by
 * `parseDivergenceDeclaration`, naming the deployment's own file and the path
 * of the entry, so the author is sent to the line they wrote.
 */

const PATH = 'backend/src/apps/acme/divergence.ts';

const grant = {
  moduleId: 'acme_credit_check',
  packageName: '@acme/endora-credit-check',
  reason: 'Holds a new business whose credit score is below the threshold agreed with finance.',
};

describe('parseDivergenceDeclaration — policyParticipantGrants (188 T064)', () => {
  it('accepts a well-formed grant', () => {
    const parsed = parseDivergenceDeclaration({ policyParticipantGrants: { 'organizations.moderation': [grant] } }, PATH);
    expect(parsed.policyParticipantGrants).toEqual({ 'organizations.moderation': [grant] });
  });

  it.each([
    ['moduleId', { ...grant, moduleId: 'Acme-Credit' }],
    ['packageName', { ...grant, packageName: '' }],
    ['reason', { ...grant, reason: 'too short' }],
  ])('refuses a malformed %s with the file and the issue path', (field, entry) => {
    expect(() => parseDivergenceDeclaration({ policyParticipantGrants: { 'organizations.moderation': [entry] } }, PATH)).toThrow(
      new RegExp(`^${PATH.replace(/[.]/g, '\\.')} is not a declaration .*policyParticipantGrants\\.organizations\\.moderation\\.0\\.${field}:`),
    );
  });

  it('leaves emptyDivergenceDeclaration unchanged, with no grant key', () => {
    const empty = emptyDivergenceDeclaration();
    expect(empty).toEqual({ omittedModules: [], decorationOrder: {}, reasons: {} });
    expect('policyParticipantGrants' in empty).toBe(false);
    expect('policyOrder' in empty).toBe(false);
  });
});
