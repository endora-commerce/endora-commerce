import { describe, expect, it } from 'vitest';
import { representativeKeptOnResubmit } from './resubmit-representative.js';

/** Who *Submit again* gives the new request to: the source's assignee, after the Organization's own. */
describe('representativeKeptOnResubmit', () => {
  it.each([
    ['nobody on the source', null, [], ['prev'], null],
    ['an assignee who may still handle it', 'prev', [], ['prev'], 'prev'],
    ['an assignee who may not any more', 'prev', [], [], null],
    ['the Organization has a representative of its own', 'prev', ['own'], ['prev', 'own'], null],
    ["the Organization's representative may not handle quotes", 'prev', ['own'], ['prev'], 'prev'],
    ["the source was handled by one of the Organization's own", 'prev', ['own', 'prev'], ['prev', 'own'], 'prev'],
    ["one of the Organization's representatives may", 'prev', ['idle', 'own'], ['prev', 'own'], null],
  ])('%s', async (_case, assignedAdminUserId, representatives, eligible, kept) => {
    const asked = new Set<string>();
    const result = await representativeKeptOnResubmit(
      {
        assigneeEligibility: async (adminUserId, organizationId) => {
          asked.add(organizationId);
          return eligible.includes(adminUserId);
        },
        salesRepAssignment: {
          listForOrganization: async (organizationId) =>
            representatives.map((adminUserId) => ({ organizationId, adminUserId })) as never,
        },
      },
      { organizationId: 'org', assignedAdminUserId },
    );
    expect(result).toBe(kept);
    expect([...asked].every((organizationId) => organizationId === 'org')).toBe(true);
  });
});
