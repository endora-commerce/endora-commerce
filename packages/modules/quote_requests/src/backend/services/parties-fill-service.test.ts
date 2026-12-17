import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { PartiesFillService, type PartiesFillServiceDeps } from './parties-fill-service.js';

/**
 * `specs/199-quote-request-parties/` T041, checkpoint A review — the fill goes on past a quote that
 * fails (counted and listed with its error code, the others still filled), and every quote it
 * leaves empty carries the real reason: several payer links, an unknown branch, or a payer some
 * other write set in the meantime.
 */
const Q = (n: number) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  businessId: `RFQ-${n}`,
  organizationId: `org-${n}`,
  salesChannelId: null,
  // `specs/213-quote-base-document/` — the fourth quote was replaced by a newer one.
  status: n === 4 ? 'Superseded' : 'Pending',
});
const QUOTES = [Q(1), Q(2), Q(3), Q(4)];

function rig(run: (quoteRequestId: string) => Promise<unknown>) {
  const resolve = vi.fn(async (organizationId: string) =>
    organizationId === 'org-2'
      ? { branch: {}, rootId: 'root', candidates: [{}, {}, {}], preset: null }
      : organizationId === 'org-3'
        ? null
        : { branch: {}, rootId: 'root', candidates: [{}], preset: 'root' },
  );
  const deps = {
    emFactory: () => ({ fork: () => ({ find: async () => QUOTES }) }),
    commandBus: { run: vi.fn(async (command: { objectId: string }) => run(command.objectId)) },
    systemScope: async <T>(_reason: string, fn: () => Promise<T>) => fn(),
    partyCandidates: { resolve },
    eventService: {},
    revisionService: {},
  } as unknown as PartiesFillServiceDeps;
  return Object.assign(new PartiesFillService(deps), { resolve });
}

describe('PartiesFillService — failures and skip reasons (199 checkpoint A)', () => {
  it('a dry run gives each quote left empty its reason', async () => {
    const report = await rig(async () => ({}) as never).run({ apply: false });
    expect(report.rows.map((row) => [row.businessId, row.payerOrganizationId, row.skipped])).toEqual([
      ['RFQ-1', 'root', null],
      ['RFQ-2', null, 'several_payer_links'],
      ['RFQ-3', null, 'branch_not_found'],
      ['RFQ-4', null, 'superseded'],
    ]);
    expect(report.failed).toEqual([]);
  });

  it('--apply catches a failing quote, counts and lists it, and fills the rest', async () => {
    const report = await rig(async (id) => {
      if (id === Q(1).id) {
        throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Quote Request was updated concurrently.');
      }
      if (id === Q(4).id) throw new Error('connection reset');
      if (id === Q(2).id) return { quoteRequestId: id, payerOrganizationId: null, skipped: 'several_payer_links' };
      return { quoteRequestId: id, payerOrganizationId: null, skipped: 'payer_set' };
    }).run({ apply: true });
    expect(report.filled).toBe(0);
    expect(report.failed).toEqual([
      { quoteRequestId: Q(1).id, businessId: 'RFQ-1', code: ERROR_CODES.VERSION_CONFLICT, message: 'Quote Request was updated concurrently.' },
      { quoteRequestId: Q(4).id, businessId: 'RFQ-4', code: 'Error', message: 'connection reset' },
    ]);
    expect(report.rows.map((row) => [row.businessId, row.skipped])).toEqual([
      ['RFQ-2', 'several_payer_links'],
      ['RFQ-3', 'payer_set'],
    ]);
  });

  it('--apply lets a ModuleDisabledError propagate instead of counting it as a failed quote', async () => {
    const service = rig(async (id) => {
      if (id === Q(2).id) throw new ModuleDisabledError('related_payers');
      return { quoteRequestId: id, payerOrganizationId: 'root', skipped: null };
    });
    await expect(service.run({ apply: true })).rejects.toBeInstanceOf(ModuleDisabledError);
  });

  it('a dry run lets a ModuleDisabledError from the candidates read propagate too', async () => {
    // Checkpoint B CR-8: the stub the rig hands in is driven directly, not reached through the
    // service's private `deps`.
    const service = rig(async () => ({}) as never);
    service.resolve.mockRejectedValueOnce(new ModuleDisabledError('organizations'));
    await expect(service.run({ apply: false })).rejects.toBeInstanceOf(ModuleDisabledError);
  });
});
