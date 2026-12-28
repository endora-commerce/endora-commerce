import { describe, expect, it, vi } from 'vitest';
import { CrmOpportunityLink } from '../entities/crm-opportunity-link.entity.js';
import type { CrmOpportunity } from '../entities/crm-opportunity.entity.js';
import { OpportunityValueService, type OpportunityValueServiceDeps } from './opportunity-value-service.js';

/** A counting quote in another currency than the Opportunity's: the figure leaves it out and names it. */
const QUOTE = { id: 'quote-1', status: 'Pending', convertedOrderId: null, organizationId: 'org-1' };

function rig(options: { narrowed: boolean; readable: boolean }) {
  const findRecord = vi.fn(async () => (options.readable ? QUOTE : null));
  const em = {
    find: async (entity: unknown) =>
      entity === CrmOpportunityLink
        ? [{ documentKind: 'quote_request', documentId: QUOTE.id }]
        : [{ documentKind: 'quote_request', statusCode: QUOTE.status }],
  };
  const service = new OpportunityValueService({
    quotesNarrowed: async () => options.narrowed,
    emFactory: () => em,
    quoteRequests: {
      isPresent: () => true,
      load: async () => ({ record: QUOTE, amount: '10.00', currency: 'PLN' }),
      findRecord,
    },
    mayRead: { orders: async () => true, quoteRequests: async () => true },
    requestRecalculation: async () => undefined,
  } as unknown as OpportunityValueServiceDeps);
  const opportunity = { id: 'opp-1', valueMode: 'computed', computedValue: '0.00', currency: 'EUR', organizationId: 'org-1' };
  const excluded = async () =>
    (await service.liveFigure(opportunity as unknown as CrmOpportunity))!.excludedDocuments.map((document) => document.id);
  return { excluded, findRecord };
}

describe('OpportunityValueService.liveFigure — the quotes the figure leaves out (specs/222 FR-008, FR-014)', () => {
  it('names them without another read while the setting is off', async () => {
    const { excluded, findRecord } = rig({ narrowed: false, readable: false });
    expect(await excluded()).toEqual([QUOTE.id]);
    expect(findRecord).not.toHaveBeenCalled();
  });

  it('names one only to a reader who may see it while the setting is on', async () => {
    expect(await rig({ narrowed: true, readable: true }).excluded()).toEqual([QUOTE.id]);
    expect(await rig({ narrowed: true, readable: false }).excluded()).toEqual([]);
  });
});
