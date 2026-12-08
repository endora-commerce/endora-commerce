import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ProjectLinkListResponseSchema,
  type OpportunityReadPort,
  type OpportunityRecord,
  type ProjectLink,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { createCrmOpportunity, submitCrmQuoteRequest } from '../../helpers/seed-crm.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { callProjects, createProject, deleteProjects } from './helpers.js';

/**
 * `specs/203-quote-led-crm/` T019 (FR-032a, research R-12) — a Project lists a quote's
 * Opportunity in quote-led mode only as its quote: the Opportunity's own row is dropped when its
 * record carries a `quoteRequestId`. A classic Opportunity is listed as before. With CRM absent
 * the Opportunity rows read unavailable, as before, and nothing is dropped.
 *
 * The CRM side (filling `quoteRequestId` while the mode is on) is not built yet, so the read
 * port is stubbed: its `findByIds` answers the paired Opportunity with a `quoteRequestId`.
 */
describe('projects — a quote’s Opportunity is listed as its quote (quote-led mode) [integration]', () => {
  let h: BackendServerHandle;
  const created: string[] = [];
  let projectId: string;
  let quoteId: string;
  let pairedId: string;
  let classicId: string;

  async function links(): Promise<ProjectLink[]> {
    const response = await callProjects(h, 'GET', `/${projectId}/links`);
    expect(response.statusCode, response.body).toBe(200);
    return ProjectLinkListResponseSchema.parse(response.json()).data;
  }

  /** The paired Opportunity answers as a quote's Opportunity in the mode. */
  function stubPairing(): void {
    const port = h.container.resolve('opportunityReadPort') as OpportunityReadPort;
    const original = port.findByIds.bind(port);
    vi.spyOn(port, 'findByIds').mockImplementation(async (ids) =>
      (await original(ids)).map(
        (record): OpportunityRecord => (record.id === pairedId ? { ...record, quoteRequestId: quoteId } : record),
      ),
    );
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const project = await createProject(h, {
      title: 'Quote-led links',
      organizationIds: [TEST_ORGANIZATION_ID],
      visibility: 'everyone',
    });
    projectId = project.id;
    created.push(project.id);
    quoteId = (await submitCrmQuoteRequest(h, { quantity: 1, desiredUnitPrice: 10 })).id;
    pairedId = (await createCrmOpportunity(h, { title: 'Quote-led pair' })).id;
    classicId = (await createCrmOpportunity(h, { title: 'Classic' })).id;
    for (const [kind, recordId] of [
      ['quote_request', quoteId],
      ['opportunity', pairedId],
      ['opportunity', classicId],
    ] as const) {
      const response = await callProjects(h, 'POST', `/${projectId}/links`, { payload: { kind, recordId } });
      expect(response.statusCode, response.body).toBe(201);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await deleteProjects(h, created);
    await teardownBackendServer(h);
  });

  it('without a pairing every linked record is listed (control)', async () => {
    expect((await links()).map((link) => link.recordId).sort()).toEqual([quoteId, pairedId, classicId].sort());
  });

  it('drops the paired Opportunity’s row and keeps the quote and the classic Opportunity', async () => {
    stubPairing();
    const shown = await links();
    expect(shown.map((link) => [link.kind, link.recordId])).toEqual(
      expect.arrayContaining([
        ['quote_request', quoteId],
        ['opportunity', classicId],
      ]),
    );
    expect(shown.map((link) => link.recordId)).not.toContain(pairedId);
    expect(shown).toHaveLength(2);
    expect(shown.every((link) => link.available)).toBe(true);
  });

  it('with CRM absent nothing new is dropped: both Opportunities read unavailable', async () => {
    stubPairing();
    await withModuleOff('crm', 'deactivated', async () => {
      const shown = await links();
      expect(shown).toHaveLength(3);
      const opportunities = shown.filter((link) => link.kind === 'opportunity');
      expect(opportunities.map((link) => link.recordId).sort()).toEqual([pairedId, classicId].sort());
      expect(opportunities.every((link) => !link.available)).toBe(true);
    });
  });
});
