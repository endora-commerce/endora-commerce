import { describe, expect, it, vi } from 'vitest';
import { createOpportunityLinkTargets } from './opportunity-link-target.js';

/**
 * `specs/209-quote-led-crm/` research R-13, A-4 — where the bell's and the reminder e-mail's link to
 * an Opportunity leads, decided for the **recipient**: a classic Opportunity keeps the CRM's page
 * (nothing asked of the permissions), an active quote's leads to its quote for a recipient who
 * holds `rfqs:handle` (or `*`), and to nothing for anybody else.
 */
describe('createOpportunityLinkTargets', () => {
  const quotes = new Map([['opp-quote', { id: 'quote-1', businessId: 'ZO/2026/000001' }]]);
  const held: Record<string, string[]> = {
    handler: ['crm:read', 'rfqs:handle'],
    viewer: ['crm:read', 'rfqs:read'],
    owner: ['*'],
    seller: ['crm:read'],
  };

  function resolver(hiddenFrom: readonly string[] = []) {
    const listPermissions = vi.fn(async (adminUserId: string) => held[adminUserId] ?? []);
    const target = createOpportunityLinkTargets({
      activeQuotes: async (ids) => new Map([...quotes].filter(([id]) => ids.includes(id))),
      permissions: { listPermissions },
      quoteVisibleTo: async (adminUserId) => !hiddenFrom.includes(adminUserId),
    });
    return { target, listPermissions };
  }

  it('is null for a classic opportunity, without asking anybody’s permissions', async () => {
    const { target, listPermissions } = resolver();
    expect(await target('opp-classic', 'seller')).toBeNull();
    expect(listPermissions).not.toHaveBeenCalled();
  });

  it('names the quote and asks the recipient’s permissions, not the acting session’s', async () => {
    const { target, listPermissions } = resolver();
    expect(await target('opp-quote', 'handler')).toEqual({ quoteRequestId: 'quote-1', mayOpen: true });
    expect(await target('opp-quote', 'owner')).toEqual({ quoteRequestId: 'quote-1', mayOpen: true });
    expect(await target('opp-quote', 'seller')).toEqual({ quoteRequestId: 'quote-1', mayOpen: false });
    expect(listPermissions.mock.calls).toEqual([['handler'], ['owner'], ['seller']]);
  });

  it('issue #3238 — lets a recipient holding rfqs:read alone open the quote', async () => {
    const { target } = resolver();
    expect(await target('opp-quote', 'viewer')).toEqual({ quoteRequestId: 'quote-1', mayOpen: true });
  });

  it('does not name a quote hidden from the recipient', async () => {
    const { target } = resolver(['handler']);
    expect(await target('opp-quote', 'handler')).toBeNull();
    expect(await target('opp-quote', 'owner')).toEqual({ quoteRequestId: 'quote-1', mayOpen: true });
  });
});
