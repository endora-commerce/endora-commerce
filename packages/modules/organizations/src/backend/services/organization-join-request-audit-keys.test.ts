import { describe, expect, it } from 'vitest';
import { ORGANIZATION_JOIN_REQUEST_AUDIT_KEYS, joinRequestAuditState } from './organization-audit-state.js';

/** `specs/191-membership-join-requests/` T017 — the snapshot's keys are a subset of the allowlist. */
describe('ORGANIZATION_JOIN_REQUEST_AUDIT_KEYS', () => {
  it('holds every key the join-request snapshot writes, and names no free text', () => {
    const state = joinRequestAuditState({
      state: 'rejected',
      origin: 'registration',
      routing: 'organization_administrators',
      operatorReason: null,
      decidedByKind: 'organization_administrator',
      expiresAt: new Date('2026-12-15T00:00:00Z'),
      version: 3,
      note: 'S191-NOTE',
      rejectionReason: 'S191-REASON',
    });
    expect(Object.keys(state).filter((key) => !ORGANIZATION_JOIN_REQUEST_AUDIT_KEYS.has(key))).toEqual([]);
    expect(state).toMatchObject({ noteLength: 9, hasRejectionReason: true });
    expect(JSON.stringify(state)).not.toMatch(/S191-/);
    for (const forbidden of ['note', 'requestedName', 'rejectionReason', 'organizationId', 'placementOrganizationId']) {
      expect(ORGANIZATION_JOIN_REQUEST_AUDIT_KEYS.has(forbidden)).toBe(false);
    }
  });
});
