import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { Organization, OrganizationStatus, VatValidationOutcome } from '../entities/organization.entity.js';
import { ORGANIZATION_AUDIT_KEYS } from './organization-audit-state.js';
import {
  OrganizationTaxIdValidationService,
  type OrganizationTaxIdValidationServiceDeps,
} from './organization-tax-id-validation-service.js';
import type { VatValidator } from './vat-validator-port.js';

/**
 * `specs/188-policy-points/` T056 (FR-036, research R-16) —
 * `organization.tax_id_validation.resolved.v1` is emitted after a validation
 * only when the Organization's previous outcome was `deferred`, the new one is
 * anything else, and the Organization is still pending. The moderation policy
 * is evaluated again on it.
 *
 * Issue #2470 — the validation's write is the `organization.tax_id_validation`
 * Command: its one audit entry is the bus's, written in the write's own
 * transaction, and names the provider and the outcome by code — never the tax
 * ID or the legal name the provider returned (`specs/conventions/audit-state.md`).
 */

const ORG = '00000000-0000-4000-8000-000000188901';
const TAX_ID = 'DE123456789';
const LEGAL_NAME = 'S2470-LEGAL-NAME';

const asSystem = <T>(fn: () => Promise<T>): Promise<T> =>
  withSystemScope('organizations unit test: organization.tax_id_validation', fn);

function harness(options: {
  previous: VatValidationOutcome | null;
  next: VatValidationOutcome;
  status?: OrganizationStatus;
  legalName?: string | null;
  events?: boolean;
}) {
  const org = {
    id: ORG,
    taxId: TAX_ID,
    legalName: null as string | null,
    status: options.status ?? 'pending_verification',
    vatValidationOutcome: options.previous,
    version: 2,
  } as unknown as Organization;
  const rows: Array<Record<string, unknown>> = [];
  /** Transactions the bus committed. */
  let commits = 0;
  const em: Record<string, unknown> = {
    findOneOrFail: async () => org,
    findOne: async () => org,
    create: (_entity: unknown, data: Record<string, unknown>) => ({ id: 'row', ...data }),
    persist: (row: Record<string, unknown>) => {
      rows.push(row);
      return em;
    },
    flush: async () => undefined,
    fork: () => em,
    transactional: async <T>(cb: (inner: unknown) => Promise<T>): Promise<T> => {
      const result = await cb(em);
      commits += 1;
      return result;
    },
  };
  const entries: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async (input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
  };
  const busEvents = { run: async <T>(fn: () => Promise<T>) => fn(), emit: () => undefined };
  const commandBus = new CommandBus({ em } as never, audit as never, busEvents as never);
  const vies: VatValidator = {
    validate: async () => ({ outcome: options.next, legalName: options.legalName ?? null, address: null, errorKind: null }),
  } as unknown as VatValidator;
  const emitted: Array<{ name: string; payload: Record<string, unknown>; committedBefore: number }> = [];
  // A variable, not a literal: the deps carry the bus the service runs its write on.
  const deps = {
    emFactory: () => em as unknown as EntityManager,
    commandBus,
    vies,
    ...(options.events === false
      ? {}
      : {
          events: {
            emit: (name: string, payload: Record<string, unknown>) => {
              emitted.push({ name, payload, committedBefore: commits });
            },
          } as never,
        }),
  };
  const service = new OrganizationTaxIdValidationService(deps as OrganizationTaxIdValidationServiceDeps);
  return { service, emitted, entries, org, rows, commits: () => commits };
}

describe('organization.tax_id_validation.resolved.v1 (188 T056)', () => {
  it('is emitted after the write commits when a deferred lookup of a pending organization resolves', async () => {
    for (const next of ['validated', 'failed', 'unverified'] as const) {
      const h = harness({ previous: 'deferred', next });
      await asSystem(() => h.service.trigger(ORG, { providerHint: 'vies' }));
      expect(h.emitted).toEqual([
        {
          name: 'organization.tax_id_validation.resolved.v1',
          payload: { eventId: expect.any(String), occurredAt: expect.any(String), organizationId: ORG, outcome: next },
          committedBefore: 1,
        },
      ]);
    }
  });

  it('is not emitted when the lookup is still deferred', async () => {
    const h = harness({ previous: 'deferred', next: 'deferred' });
    await asSystem(() => h.service.trigger(ORG, { providerHint: 'vies' }));
    expect(h.emitted).toEqual([]);
  });

  it('is not emitted when the previous outcome was not deferred', async () => {
    for (const previous of [null, 'validated', 'failed', 'unverified'] as const) {
      const h = harness({ previous, next: 'validated' });
      await asSystem(() => h.service.trigger(ORG, { providerHint: 'vies' }));
      expect(h.emitted).toEqual([]);
    }
  });

  it('is not emitted for an organization that is no longer pending', async () => {
    for (const status of ['active', 'blocked', 'rejected'] as const) {
      const h = harness({ previous: 'deferred', next: 'validated', status });
      await asSystem(() => h.service.trigger(ORG, { providerHint: 'vies' }));
      expect(h.emitted).toEqual([]);
    }
  });

  it('is not emitted by a composition that wires no event bus', async () => {
    const h = harness({ previous: 'deferred', next: 'validated', events: false });
    await expect(asSystem(() => h.service.trigger(ORG, { providerHint: 'vies' }))).resolves.toBeDefined();
    expect(h.emitted).toEqual([]);
  });
});

describe('organization.tax_id_validation — one Command entry (#2470)', () => {
  it('records one entry on the bus, in the write’s transaction: provider, outcome and auto-fill, no values', async () => {
    const h = harness({ previous: null, next: 'validated', status: 'active', legalName: LEGAL_NAME });

    const result = await asSystem(() => h.service.trigger(ORG, { providerHint: 'vies', applyAutoFill: true }));

    expect(h.commits()).toBe(1);
    expect(h.entries).toHaveLength(1);
    const [entry] = h.entries;
    expect(entry).toMatchObject({
      action: 'organization.tax_id_validation',
      objectType: 'organization',
      objectId: ORG,
      stateBefore: null,
      stateAfter: { provider: 'vies', outcome: 'validated', appliedAutoFill: true, changedFields: ['legalName'] },
    });
    for (const key of Object.keys(entry!.stateAfter ?? {})) expect(ORGANIZATION_AUDIT_KEYS.has(key), key).toBe(true);
    const recorded = JSON.stringify([entry!.stateBefore, entry!.stateAfter]);
    for (const value of [TAX_ID, LEGAL_NAME, ORG]) expect(recorded).not.toContain(value);

    // The write itself is unchanged: the history row, the summary and the auto-fill.
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0]).toMatchObject({ organizationId: ORG, provider: 'vies', outcome: 'validated', taxIdValue: TAX_ID });
    expect(h.org).toMatchObject({ vatValidationProvider: 'vies', vatValidationOutcome: 'validated', legalName: LEGAL_NAME });
    expect(result.organization).toEqual({ id: ORG, legalName: LEGAL_NAME, version: 2 });
  });

  it('records appliedAutoFill false when nothing was filled in', async () => {
    const h = harness({ previous: null, next: 'failed', status: 'active' });

    const result = await asSystem(() => h.service.trigger(ORG, { providerHint: 'vies' }));

    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]!.stateAfter).toEqual({ provider: 'vies', outcome: 'failed', appliedAutoFill: false });
    expect(result.organization).toBeNull();
  });
});
