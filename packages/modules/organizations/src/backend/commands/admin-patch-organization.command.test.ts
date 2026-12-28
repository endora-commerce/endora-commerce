import { AssertionError } from 'node:assert';
import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { Organization } from '../entities/organization.entity.js';
import { organizationFieldSetRegistration } from '../forms/organization-field-set.js';
import { ORGANIZATION_AUDIT_KEYS } from '../services/organization-audit-state.js';
import { makeAdminPatchOrganizationCommand } from './admin-patch-organization.command.js';

/**
 * `organization.admin_patch` records names and structure, never values
 * (`specs/conventions/audit-state.md` §6, D-288, issue #470, owner ruling O-2):
 * the Organization *is* the tenant, and its name, tax id, reasons, order
 * e-mails and custom-field values are that tenant's values. The Command runs
 * through the real {@link CommandBus} over a fake ORM with a recording audit
 * port, so what is checked is what the bus hands the audit log.
 */

// ---------------------------------------------------------------------------
// The sentinel assertion. A local copy of `expectNoAuditValues` from
// `@endora-commerce/test-kit/audit`, as the other modules' sentinel tests keep
// it: this package does not depend on the test kit.
// ---------------------------------------------------------------------------
type Sentinel = string | number;

function expectNoAuditValues(entries: ReadonlyArray<Record<string, unknown>>, sentinels: readonly Sentinel[]): void {
  if (entries.length === 0) throw new AssertionError({ message: 'no audit entry to inspect' });
  const leaks: string[] = [];
  const hit = (text: string, sentinel: Sentinel) =>
    typeof sentinel === 'number' ? text.includes(String(sentinel)) : text.toLowerCase().includes(sentinel.toLowerCase());
  const walk = (value: unknown, path: string): void => {
    if (value === null || value === undefined || value instanceof Date) return;
    if (Array.isArray(value)) return value.forEach((item, index) => walk(item, `${path}[${index}]`));
    if (typeof value === 'object') {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        for (const sentinel of sentinels) if (typeof sentinel === 'string' && hit(key, sentinel)) leaks.push(`${path}{${key}}`);
        walk(child, `${path}.${key}`);
      }
      return;
    }
    for (const sentinel of sentinels) {
      if (typeof value === 'number' ? value === sentinel : hit(String(value), sentinel)) {
        leaks.push(`${path} = ${JSON.stringify(value)}`);
      }
    }
  };
  entries.forEach((entry, index) => {
    walk(entry['stateBefore'], `[${index}] ${String(entry['action'])} stateBefore`);
    walk(entry['stateAfter'], `[${index}] ${String(entry['action'])} stateAfter`);
  });
  if (leaks.length > 0) {
    throw new AssertionError({ message: `the audit log carries tenant-scoped values:\n  ${leaks.join('\n  ')}` });
  }
}
// ---------------------------------------------------------------------------

const ORG = '00000000-0000-4000-8000-0000000470a1';
const PARENT = '00000000-0000-4000-8000-0000000470a2';
const WAREHOUSE = '00000000-0000-4000-8000-0000000470a3';

const S = {
  name: 'S470-NAME',
  newName: 'S470-RENAMED',
  legalName: 'S470-LEGAL',
  taxId: 'S470TAXID47',
  street: 'S470-STREET',
  email: 's470@example.test',
  newEmail: 's470-new@example.test',
  blockedReason: 'S470-BLOCK-REASON',
  rejectedReason: 'S470-REJECT-REASON',
  customField: 'S470-CF',
} as const;

function sentinelOrganization(): Organization {
  return {
    id: ORG,
    name: S.name,
    legalName: S.legalName,
    taxId: S.taxId,
    status: 'blocked',
    vatStatus: 'vat_payer',
    isPersonal: false,
    registeredAddress: { street: S.street, city: 'S470-CITY', postalCode: '47-047', country: 'PL' },
    orderConfirmationEmails: [S.email],
    fulfilmentStrategy: null,
    fulfilmentStrategyWarehouseOrder: null,
    parentId: PARENT,
    path: `/${PARENT}/${ORG}/`,
    version: 4,
    blockedReason: S.blockedReason,
    blockedAt: new Date('2026-11-01T00:00:00Z'),
    rejectedReason: S.rejectedReason,
    rejectedAt: null,
    approvedAt: null,
    customFieldValues: { tier: `${S.customField}-OLD`, region: `${S.customField}-KEPT`, legacy: `${S.customField}-GONE` },
    createdAt: new Date('2026-10-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
    deletedAt: null,
  } as unknown as Organization;
}

function harness() {
  const org = sentinelOrganization();
  const audits: Array<Record<string, unknown>> = [];
  const em = {
    async findOne(_entity: unknown, where: { id: string }) {
      return where.id === ORG ? org : null;
    },
    // Issue #1031 — the value store: the row's lock, and the row of the changed values.
    execute: async () => [],
    create: (_entity: unknown, data: Record<string, unknown>) => ({ id: '00000000-0000-4000-8000-000000001031', ...data }),
    persist: () => {},
    async flush() {},
    async transactional<T>(cb: (em: EntityManager) => Promise<T>): Promise<T> {
      return cb(em as unknown as EntityManager);
    },
  };
  const orm = { em: { fork: () => em } } as unknown as MikroORM;
  const audit = {
    recordWithin(_em: EntityManager, input: Record<string, unknown>) {
      audits.push(input);
      return {} as never;
    },
  } as unknown as AuditPort;
  const bus = new CommandBus(orm, audit, new EventBus<Record<string, EventBase>>());
  return { org, audits, bus };
}

const asSystem = <T>(fn: () => Promise<T>): Promise<T> =>
  withSystemScope('organizations unit test: admin patch sentinel', fn);

const SENTINELS = [
  S.name,
  S.newName,
  S.legalName,
  S.taxId,
  S.street,
  S.email,
  S.newEmail,
  S.blockedReason,
  S.rejectedReason,
  S.customField,
  ORG,
  PARENT,
];

describe('organization.admin_patch — audit state (D-288, #470 O-2)', () => {
  it('records the names of the changed fields and custom fields, and no value', async () => {
    const h = harness();

    await asSystem(() =>
      h.bus.run(
        makeAdminPatchOrganizationCommand({
          organizationId: ORG,
          changes: {
            name: S.newName,
            orderConfirmationEmails: [S.email, S.newEmail],
            fulfilmentStrategy: 'defined_order',
            fulfilmentStrategyWarehouseOrder: [WAREHOUSE],
            // Sent, but the same as stored: not a change.
            vatStatus: 'vat_payer',
          },
          assertCurrent: () => {},
          mergeCustomFieldValues: async (current) => {
            const next: Record<string, unknown> = { ...current, tier: S.customField, acquisition_source: `${S.customField}-NEW` };
            delete next['legacy'];
            return next;
          },
        }),
      ),
    );

    expect(h.org.name).toBe(S.newName);
    expect(h.org.customFieldValues).toMatchObject({ tier: S.customField, region: `${S.customField}-KEPT` });

    expectNoAuditValues(h.audits, SENTINELS);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'organization.admin_patch',
      objectType: 'organization',
      objectId: ORG,
      stateBefore: { status: 'blocked', vatStatus: 'vat_payer', fulfilmentStrategy: null },
      stateAfter: {
        // Issue #1468 — moderation writes the status; the PATCH only records it as context.
        status: 'blocked',
        vatStatus: 'vat_payer',
        fulfilmentStrategy: 'defined_order',
        changedFields: ['fulfilmentStrategy', 'fulfilmentStrategyWarehouseOrder', 'name', 'orderConfirmationEmails'],
        changedCustomFields: ['acquisition_source', 'legacy', 'tier'],
      },
    });
  });

  it('records empty name lists when a PATCH changes nothing', async () => {
    const h = harness();
    await asSystem(() =>
      h.bus.run(
        makeAdminPatchOrganizationCommand({
          organizationId: ORG,
          changes: { name: S.name },
          assertCurrent: () => {},
        }),
      ),
    );
    expectNoAuditValues(h.audits, SENTINELS);
    expect(h.audits[0]).toMatchObject({ stateAfter: { changedFields: [], changedCustomFields: [] } });
  });

  it('holds every recorded top-level key to ORGANIZATION_AUDIT_KEYS', async () => {
    const h = harness();
    await asSystem(() =>
      h.bus.run(
        makeAdminPatchOrganizationCommand({
          organizationId: ORG,
          changes: { name: S.newName, vatStatus: 'reverse_charge' },
          assertCurrent: () => {},
          mergeCustomFieldValues: async (current) => ({ ...current, tier: S.customField }),
        }),
      ),
    );
    const keys = h.audits.flatMap((entry) => [
      ...Object.keys((entry['stateBefore'] ?? {}) as object),
      ...Object.keys((entry['stateAfter'] ?? {}) as object),
    ]);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(ORGANIZATION_AUDIT_KEYS.has(key), key).toBe(true);
  });
});

describe('organization.admin_patch — fieldInput, the slot projection seam (193 T156, issue #2080)', () => {
  const patch = (changes: Parameters<typeof makeAdminPatchOrganizationCommand>[0]['changes']) =>
    makeAdminPatchOrganizationCommand({ organizationId: ORG, changes, assertCurrent: () => {} });

  it('sent() answers the field-set keys the patch sets, and nothing else', () => {
    const command = patch({ name: S.newName, fulfilmentStrategyWarehouseOrder: [WAREHOUSE], vatStatus: undefined });
    expect(command.fieldInput?.sent()).toEqual({ name: S.newName, fulfilmentStrategyWarehouseOrder: [WAREHOUSE] });
    expect(patch({}).fieldInput?.sent()).toEqual({});
  });

  it('writes a derived value in run: the writer projects it in after and changed, and the audit state names it (D-300.79)', async () => {
    const h = harness();
    const command = patch({ name: S.name });
    command.fieldInput!.derive({ fulfilmentStrategy: 'any' });
    expect(command.fieldInput!.sent()).toEqual({ name: S.name, fulfilmentStrategy: 'any' });
    const result = await asSystem(() => h.bus.run(command));
    expect(h.org.fulfilmentStrategy).toBe('any');
    // The run-based half of `field-rules.md` §2, which `expectFieldSetWriters` leaves to this test.
    const writer = organizationFieldSetRegistration.writers.find((entry) => entry.on.action === 'organization.admin_patch')!;
    expect(writer.derivedInput).toBe(true);
    const projected = writer.project(command.hookData!(result)) as { after: Record<string, unknown>; changed: string[] };
    expect(projected.after['fulfilmentStrategy']).toBe('any');
    expect(projected.changed).toEqual(['fulfilmentStrategy']);
    expect(h.audits[0]).toMatchObject({ stateAfter: { fulfilmentStrategy: 'any', changedFields: ['fulfilmentStrategy'] } });
  });

  it('refuses a derived value the admin PATCH schema refuses', () => {
    const command = patch({});
    expect(() => command.fieldInput!.derive({ fulfilmentStrategy: 'teleport' })).toThrow();
    expect(command.fieldInput!.sent()).toEqual({});
  });

  it('does not name a derived value equal to the stored one', async () => {
    const h = harness();
    h.org.fulfilmentStrategy = 'any';
    const command = patch({});
    command.fieldInput!.derive({ fulfilmentStrategy: 'any' });
    await asSystem(() => h.bus.run(command));
    expect(h.audits[0]).toMatchObject({ stateAfter: { changedFields: [] } });
  });
});
