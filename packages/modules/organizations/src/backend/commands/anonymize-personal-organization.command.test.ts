import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { sealedErasureGrants } from '@endora-commerce/test-kit/command-middleware';
import type { Organization } from '../entities/organization.entity.js';
import { ANONYMIZED_ORGANIZATION_NAME } from '../services/personal-organization-service.js';
import { makeAnonymizePersonalOrganizationCommand } from './anonymize-personal-organization.command.js';

/**
 * `organization.anonymized` (issue #2039; `specs/193-admin-form-extensions/`
 * T134): the retention sweep's scrub of a member-less personal organisation
 * runs on the Command Bus, so the write and its one audit entry share the
 * bus's transaction. It keeps the action, the null actor and the names-only
 * state the hand-written entry had. Run through the real {@link CommandBus}
 * over a fake ORM with a recording audit port, so what is checked is what the
 * bus hands the audit log.
 */

const ORG = '00000000-0000-4000-8000-000000203901';

/**
 * The erasure as the composition declares it (`specs/189-command-middleware/` D-296.12): the bus
 * binds the grant `ctx.erasureGrant('organization.anonymized')` hands this module.
 */
const GRANTS = sealedErasureGrants([{ action: 'organization.anonymized', moduleId: 'organizations' }]);
const scrub = () => makeAnonymizePersonalOrganizationCommand({ organizationId: ORG, erasure: GRANTS.grantOf('organization.anonymized') });

function personalOrganization(over: Partial<Organization> = {}): Organization {
  return {
    id: ORG,
    name: 'Jan Kowalski',
    legalName: 'Jan Kowalski JDG',
    taxId: null,
    status: 'blocked',
    vatStatus: 'vat_exempt',
    isPersonal: true,
    registeredAddress: { street: 'ul. Prosta 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
    orderConfirmationEmails: ['jan@example.test', 'jan.2@example.test'],
    customFieldValues: { vip: true, loyalty_id: 'L-1' },
    blockedReason: 'Chargeback on order 17',
    rejectedReason: null,
    deletedAt: null,
    ...over,
  } as unknown as Organization;
}

function harness(org: Organization | null, options: { failAudit?: boolean } = {}) {
  const audits: Array<Record<string, unknown>> = [];
  let flushes = 0;
  const statements: Array<{ sql: string; params: unknown[]; flushes: number }> = [];
  const em = {
    async findOne(_entity: unknown, where: { id: string }) {
      return org !== null && where.id === org.id ? org : null;
    },
    async flush() {
      flushes += 1;
    },
    async execute(sql: string, params: unknown[]) {
      statements.push({ sql, params, flushes });
      return [];
    },
    async transactional<T>(cb: (em: EntityManager) => Promise<T>): Promise<T> {
      return cb(em as unknown as EntityManager);
    },
  };
  const orm = { em: { fork: () => em } } as unknown as MikroORM;
  const audit = {
    recordWithin(_em: EntityManager, input: Record<string, unknown>) {
      if (options.failAudit) throw new Error('audit unavailable');
      audits.push(input);
      return {} as never;
    },
  } as unknown as AuditPort;
  const bus = new CommandBus(orm, audit, new EventBus<Record<string, EventBase>>(), { erasureGrants: GRANTS.registry });
  return { audits, bus, statements, flushes: () => flushes };
}

const asSweep = <T>(fn: () => Promise<T>): Promise<T> =>
  withSystemScope('organizations unit test: the retention sweep’s organisation scrub', fn);

describe('organization.anonymized, the personal-organisation erasure (#2039, T134)', () => {
  it('deletes the past values the history kept, once the flush holds the row (#1031)', async () => {
    const { bus, statements } = harness(personalOrganization());
    await asSweep(() => bus.run(scrub()));
    expect(statements).toEqual([
      { sql: 'delete from "organization_value_changes" where "organization_id" = ?', params: [ORG], flushes: 1 },
    ]);
  });

  it('is the scrub’s own action and record, as the hand-written entry was', () => {
    const command = makeAnonymizePersonalOrganizationCommand({ organizationId: ORG });
    expect(command.action).toBe('organization.anonymized');
    expect(command.objectType).toBe('organization');
    expect(command.objectId).toBe(ORG);
  });

  it('carries its erasure grant, and without it the bus refuses the scrub, writing nothing (189 D-296.12)', async () => {
    expect(scrub().erasure).toBe(GRANTS.grantOf('organization.anonymized'));
    const org = personalOrganization();
    const { audits, bus, flushes } = harness(org);
    await expect(asSweep(() => bus.run(makeAnonymizePersonalOrganizationCommand({ organizationId: ORG })))).rejects.toMatchObject({
      code: 'COMMAND_ERASURE_UNBOUND',
    });
    expect(org.name).toBe('Jan Kowalski');
    expect(audits).toEqual([]);
    expect(flushes()).toBe(0);
  });

  it('writes every part of the scrub and keeps the status and the country', async () => {
    const org = personalOrganization();
    const { bus, flushes } = harness(org);
    const result = await asSweep(() => bus.run(scrub()));

    expect(result).toBe(org);
    expect(org.name).toBe(ANONYMIZED_ORGANIZATION_NAME);
    expect(org.legalName).toBeNull();
    expect(org.orderConfirmationEmails).toEqual([]);
    expect(org.customFieldValues).toEqual({});
    expect(org.blockedReason).toBeNull();
    expect(org.rejectedReason).toBeNull();
    expect(org.registeredAddress).toEqual({ street: '-', city: '-', postalCode: '-', country: 'PL' });
    expect(org.deletedAt).toBeInstanceOf(Date);
    // Issue #843 — the block stays; only its reason, which is the person's, goes.
    expect(org.status).toBe('blocked');
    expect(flushes()).toBe(1);
  });

  it('records exactly one entry, with the null actor and names and counts only', async () => {
    const org = personalOrganization();
    const { audits, bus } = harness(org);
    await asSweep(() => bus.run(scrub()));

    expect(audits).toHaveLength(1);
    const [entry] = audits;
    expect(entry).toMatchObject({
      actorAdminUserId: null,
      action: 'organization.anonymized',
      objectType: 'organization',
      objectId: ORG,
    });
    expect(entry!.stateBefore).toEqual({
      wasDeleted: false,
      hadLegalName: true,
      orderConfirmationEmailCount: 2,
      customFieldKeys: ['loyalty_id', 'vip'],
      hadBlockedReason: true,
      hadRejectedReason: false,
    });
    expect(entry!.stateAfter).toEqual({ anonymizedAt: (org.deletedAt as Date).toISOString(), isPersonal: true });
    // None of the erased data reaches the entry.
    const written = JSON.stringify(entry);
    for (const erased of ['Jan', 'Kowalski', 'Prosta', 'Warszawa', 'example.test', 'Chargeback', 'L-1']) {
      expect(written).not.toContain(erased);
    }
  });

  it('keeps an operator’s earlier soft delete, and records that the row was deleted', async () => {
    const deletedAt = new Date('2026-03-04T05:06:07.000Z');
    const org = personalOrganization({ deletedAt });
    const { audits, bus } = harness(org);
    await asSweep(() => bus.run(scrub()));

    expect(org.deletedAt).toBe(deletedAt);
    expect(audits[0]!.stateBefore).toMatchObject({ wasDeleted: true });
  });

  it('writes and records nothing on a row the scrub already finished (convergent, #800)', async () => {
    const org = personalOrganization({
      name: ANONYMIZED_ORGANIZATION_NAME,
      legalName: null,
      orderConfirmationEmails: [],
      customFieldValues: {},
      blockedReason: null,
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
      deletedAt: new Date('2026-03-04T05:06:07.000Z'),
    });
    const { audits, bus, flushes } = harness(org);
    const result = await asSweep(() => bus.run(scrub()));

    expect(result).toBe(org);
    expect(audits).toEqual([]);
    expect(flushes()).toBe(0);
  });

  it('fails when the organisation is gone, writing nothing', async () => {
    const { audits, bus } = harness(null);
    await expect(asSweep(() => bus.run(scrub()))).rejects.toThrow();
    expect(audits).toEqual([]);
  });

  it('fails with the audit log, so the scrub never commits unrecorded', async () => {
    const org = personalOrganization();
    const { bus } = harness(org, { failAudit: true });
    await expect(asSweep(() => bus.run(scrub()))).rejects.toThrow(
      'audit unavailable',
    );
  });
});
