import { describe, expect, it, vi } from 'vitest';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import type { CrmNotification } from './crm-notifier.js';
import { OpportunityStallService, STALL_DIGEST_ABOVE, type StallClaim } from './opportunity-stall-service.js';

/**
 * `specs/224-crm-stalled-opportunities/` FR-020 – FR-028, `contracts/stall-detection.md` §2 – §4 —
 * the pass's delivery: who is told, the summary above five, the stay that ended, the bell switched
 * off, and the claims given back when it is known nothing was written. The SQL is the integration
 * test's; here the four steps are stood in for.
 */

const NOW = new Date('2026-12-27T10:00:00.000Z');
const ORG = 'org-1';

function claim(overrides: Partial<StallClaim> = {}): StallClaim {
  return {
    id: `fact-${Math.random().toString(36).slice(2, 8)}`,
    opportunityId: 'opp-1',
    number: 'OPP-000001',
    organizationId: ORG,
    assignedAdminUserId: 'anna',
    statusName: 'Offer sent',
    thresholdDays: 7,
    ...overrides,
  };
}

interface Admin {
  id: string;
  status: string;
  deletedAt: Date | null;
}

function harness(options: {
  claims: StallClaim[];
  admins?: Admin[];
  permissions?: Record<string, string[]>;
  unreachable?: string[];
  defaultRep?: string | null;
  current?: (claim: StallClaim) => boolean;
  notify?: (notification: CrmNotification) => Promise<'recorded' | 'not-present'>;
  adminLookup?: () => Promise<Admin[]>;
}) {
  const admins = options.admins ?? [
    { id: 'anna', status: 'active', deletedAt: null },
    { id: 'rep', status: 'active', deletedAt: null },
  ];
  const settled: Array<{ ids: string[]; outcome: string | null; recipient: string | null }> = [];
  const notified: CrmNotification[] = [];
  const service = new OpportunityStallService({
    emFactory: (() => ({})) as never,
    commandBus: {} as never,
    adminUsers: {
      findByIds: vi.fn(options.adminLookup ?? (async (ids: string[]) => admins.filter((admin) => ids.includes(admin.id)))),
    } as never,
    permissions: { listPermissions: vi.fn(async (id: string) => options.permissions?.[id] ?? ['crm:read']) } as never,
    canReach: vi.fn(async (id: string) => !(options.unreachable ?? []).includes(id)),
    defaultRepresentative: vi.fn(async () => (options.defaultRep === undefined ? 'rep' : options.defaultRep)),
    notifier: {
      notify: vi.fn(async (notification: CrmNotification) => {
        notified.push(notification);
        return options.notify ? options.notify(notification) : 'recorded';
      }),
    },
    quoteLedOn: async () => false,
    log: vi.fn(),
  });
  // The SQL steps, stood in for.
  const internals = service as unknown as {
    detect: (now: Date) => Promise<number>;
    interruptStale: (now: Date) => Promise<number>;
    lapseOverdue: (now: Date) => Promise<number>;
    claimDue: (now: Date) => Promise<StallClaim[]>;
    held: (claims: StallClaim[], now: Date, quoteLedOn: boolean) => Promise<Map<string, boolean>>;
    settle: (ids: string[], outcome: string | null, recipient: string | null, now: Date) => Promise<void>;
  };
  internals.detect = vi.fn(async () => 0);
  internals.interruptStale = vi.fn(async () => 0);
  internals.lapseOverdue = vi.fn(async () => 0);
  internals.claimDue = vi.fn(async () => options.claims);
  internals.held = vi.fn(async (claims: StallClaim[]) => new Map(claims.map((c) => [c.id, options.current ? options.current(c) : true])));
  internals.settle = vi.fn(async (ids: string[], outcome: string | null, recipient: string | null) => {
    settled.push({ ids: [...ids], outcome, recipient });
  });
  return { service, settled, notified, internals };
}

const outcomeOf = (settled: Array<{ ids: string[]; outcome: string | null; recipient: string | null }>, id: string) =>
  settled.find((entry) => entry.ids.includes(id));

describe('OpportunityStallService.sweep — who is told (FR-022)', () => {
  it('tells the assignee, with the sentence for the assignee', async () => {
    const one = claim();
    const { service, settled, notified } = harness({ claims: [one] });
    await service.sweep(NOW);
    expect(notified).toEqual([expect.objectContaining({ kind: 'crm.opportunity.stalled', targetAdminUserId: 'anna', opportunityId: 'opp-1' })]);
    expect(outcomeOf(settled, one.id)).toEqual({ ids: [one.id], outcome: 'bell', recipient: 'anna' });
  });

  it('falls back to the default representative — unassigned, deactivated, without crm:read, out of reach — saying nobody usable is assigned', async () => {
    const cases: Array<Parameters<typeof harness>[0]> = [
      { claims: [claim({ assignedAdminUserId: null })] },
      { claims: [claim()], admins: [{ id: 'anna', status: 'disabled', deletedAt: null }, { id: 'rep', status: 'active', deletedAt: null }] },
      { claims: [claim()], permissions: { anna: ['orders:read'], rep: ['*'] } },
      { claims: [claim()], unreachable: ['anna'] },
    ];
    for (const options of cases) {
      const { service, settled, notified } = harness(options);
      await service.sweep(NOW);
      expect(notified).toEqual([expect.objectContaining({ kind: 'crm.opportunity.stalled_unassigned', targetAdminUserId: 'rep' })]);
      expect(settled[0]).toMatchObject({ outcome: 'bell', recipient: 'rep' });
    }
  });

  it('records no_recipient when the default representative does not qualify either, or there is none', async () => {
    for (const options of [
      { claims: [claim({ assignedAdminUserId: null })], defaultRep: null },
      { claims: [claim({ assignedAdminUserId: null })], permissions: { rep: ['orders:read'] } },
      { claims: [claim({ assignedAdminUserId: null })], unreachable: ['rep'] },
    ] satisfies Array<Parameters<typeof harness>[0]>) {
      const { service, settled, notified } = harness(options);
      await service.sweep(NOW);
      expect(notified).toEqual([]);
      expect(settled[0]).toMatchObject({ outcome: 'no_recipient', recipient: null });
    }
  });
});

describe('OpportunityStallService.sweep — the summary (FR-026)', () => {
  it(`writes single entries up to ${STALL_DIGEST_ABOVE} for one person, and one summary above`, async () => {
    const five = Array.from({ length: STALL_DIGEST_ABOVE }, () => claim());
    const few = harness({ claims: five });
    await few.service.sweep(NOW);
    expect(few.notified).toHaveLength(5);
    expect(few.notified.every((n) => n.kind === 'crm.opportunity.stalled')).toBe(true);

    const seven = [...Array.from({ length: 6 }, () => claim()), claim({ assignedAdminUserId: null })];
    const many = harness({ claims: seven, admins: [{ id: 'anna', status: 'active', deletedAt: null }, { id: 'rep', status: 'active', deletedAt: null }], defaultRep: 'anna' });
    await many.service.sweep(NOW);
    expect(many.notified).toEqual([
      expect.objectContaining({
        kind: 'crm.opportunity.stalled_digest',
        targetAdminUserId: 'anna',
        title: '7 opportunities have stalled; nobody usable is assigned to 1 of them',
      }),
    ]);
    expect(many.settled).toEqual([{ ids: seven.map((c) => c.id), outcome: 'digest', recipient: 'anna' }]);
  });
});

describe('OpportunityStallService.sweep — nothing written', () => {
  it('a claim whose stay ended, or is no longer stalled, is ended and tells nobody (US2-5)', async () => {
    const ended = claim();
    const { service, settled, notified } = harness({ claims: [ended], current: () => false });
    await service.sweep(NOW);
    expect(notified).toEqual([]);
    expect(settled).toEqual([{ ids: [ended.id], outcome: 'ended', recipient: null }]);
  });

  it('a claim taken by somebody else meanwhile is neither delivered nor settled', async () => {
    const gone = claim();
    const { service, settled, notified, internals } = harness({ claims: [gone] });
    internals.held = vi.fn(async () => new Map());
    await service.sweep(NOW);
    expect(notified).toEqual([]);
    expect(settled).toEqual([]);
  });

  it('with the bell off, records not_present and replays nothing later (FR-028)', async () => {
    const one = claim();
    const { service, settled } = harness({ claims: [one], notify: async () => 'not-present' });
    await service.sweep(NOW);
    expect(settled).toEqual([{ ids: [one.id], outcome: 'not_present', recipient: 'anna' }]);
  });

  it('gives a claim back when the recipient lookup throws, and lets the others go on', async () => {
    const first = claim({ organizationId: 'org-broken' });
    const second = claim({ organizationId: 'org-2', assignedAdminUserId: 'rep' });
    const { service, settled } = harness({ claims: [first, second] });
    const original = (service as unknown as { recipientOf: (c: StallClaim) => Promise<unknown> }).recipientOf.bind(service);
    (service as unknown as { recipientOf: (c: StallClaim) => Promise<unknown> }).recipientOf = async (c: StallClaim) => {
      if (c.organizationId === 'org-broken') throw new Error('reach lookup failed');
      return original(c);
    };
    await service.sweep(NOW);
    expect(outcomeOf(settled, first.id)).toMatchObject({ outcome: null });
    expect(outcomeOf(settled, second.id)).toMatchObject({ outcome: 'bell', recipient: 'rep' });
  });

  it('gives back what a write that threw had not written', async () => {
    const one = claim();
    const { service, settled } = harness({ claims: [one], notify: async () => { throw new Error('bell store down'); } });
    await service.sweep(NOW);
    expect(settled).toEqual([{ ids: [one.id], outcome: null, recipient: null }]);
  });

  it('rethrows a module switched off, having given every claim back', async () => {
    const claims = [claim(), claim()];
    const { service, settled } = harness({
      claims,
      adminLookup: async () => {
        throw new ModuleDisabledError('admin_users');
      },
    });
    await expect(service.sweep(NOW)).rejects.toBeInstanceOf(ModuleDisabledError);
    expect(settled.flatMap((entry) => (entry.outcome === null ? entry.ids : [])).sort()).toEqual(claims.map((c) => c.id).sort());
  });
});

describe('OpportunityStallService.hasStallWork', () => {
  it('asks one yes/no question over the pass\'s own three row sources, through anyRowExists', async () => {
    const execute = vi.fn(async (_sql: string, _params: unknown[]) => [{ has_work: true }]);
    const service = new OpportunityStallService({
      emFactory: () => ({ execute }) as never,
      commandBus: {} as never,
      adminUsers: {} as never,
      permissions: {} as never,
      canReach: async () => true,
      defaultRepresentative: async () => null,
      notifier: { notify: async () => 'recorded' },
      quoteLedOn: async () => false,
      log: () => undefined,
    });
    expect(await service.hasStallWork(NOW)).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
    const [sql] = execute.mock.calls[0]!;
    expect(sql).toMatch(/^select \(exists\(select 1 from "crm_opportunities" o/);
    expect(sql.match(/exists\(select 1 /g)).toHaveLength(3);
    expect(sql).toContain(`f."alert_state" = 'pending'`);
    expect(sql).toContain(`f."alert_state" = 'sending'`);
  });
});
