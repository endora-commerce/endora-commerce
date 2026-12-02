import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Organization, OrganizationStatus, VatValidationOutcome } from '../entities/organization.entity.js';
import { OrganizationTaxIdValidationService } from './organization-tax-id-validation-service.js';
import type { VatValidator } from './vat-validator-port.js';

/**
 * `specs/188-policy-points/` T056 (FR-036, research R-16) —
 * `organization.tax_id_validation.resolved.v1` is emitted after a validation
 * only when the Organization's previous outcome was `deferred`, the new one is
 * anything else, and the Organization is still pending. The moderation policy
 * is evaluated again on it.
 */

const ORG = '00000000-0000-4000-8000-000000188901';

function harness(options: { previous: VatValidationOutcome | null; next: VatValidationOutcome; status?: OrganizationStatus }) {
  const org = {
    id: ORG,
    taxId: 'DE123456789',
    status: options.status ?? 'pending_verification',
    vatValidationOutcome: options.previous,
    version: 2,
  } as unknown as Organization;
  const flushed: string[] = [];
  const em = {
    findOneOrFail: async () => org,
    create: (_entity: unknown, data: Record<string, unknown>) => ({ id: 'row', ...data }),
    persist: () => em,
    flush: async () => {
      flushed.push(String(org.vatValidationOutcome));
    },
  };
  const vies: VatValidator = {
    validate: async () => ({ outcome: options.next, legalName: null, address: null, errorKind: null }),
  } as unknown as VatValidator;
  const emitted: Array<{ name: string; payload: Record<string, unknown>; flushedBefore: number }> = [];
  const service = new OrganizationTaxIdValidationService({
    emFactory: () => em as unknown as EntityManager,
    vies,
    events: {
      emit: (name: string, payload: Record<string, unknown>) => {
        emitted.push({ name, payload, flushedBefore: flushed.length });
      },
    } as never,
  });
  return { service, emitted, flushed };
}

describe('organization.tax_id_validation.resolved.v1 (188 T056)', () => {
  it('is emitted after the flush when a deferred lookup of a pending organization resolves', async () => {
    for (const next of ['validated', 'failed', 'unverified'] as const) {
      const h = harness({ previous: 'deferred', next });
      await h.service.trigger(ORG, { providerHint: 'vies' });
      expect(h.emitted).toEqual([
        {
          name: 'organization.tax_id_validation.resolved.v1',
          payload: { eventId: expect.any(String), occurredAt: expect.any(String), organizationId: ORG, outcome: next },
          flushedBefore: 2,
        },
      ]);
    }
  });

  it('is not emitted when the lookup is still deferred', async () => {
    const h = harness({ previous: 'deferred', next: 'deferred' });
    await h.service.trigger(ORG, { providerHint: 'vies' });
    expect(h.emitted).toEqual([]);
  });

  it('is not emitted when the previous outcome was not deferred', async () => {
    for (const previous of [null, 'validated', 'failed', 'unverified'] as const) {
      const h = harness({ previous, next: 'validated' });
      await h.service.trigger(ORG, { providerHint: 'vies' });
      expect(h.emitted).toEqual([]);
    }
  });

  it('is not emitted for an organization that is no longer pending', async () => {
    for (const status of ['active', 'blocked', 'rejected'] as const) {
      const h = harness({ previous: 'deferred', next: 'validated', status });
      await h.service.trigger(ORG, { providerHint: 'vies' });
      expect(h.emitted).toEqual([]);
    }
  });

  it('is not emitted by a composition that wires no event bus', async () => {
    const service = new OrganizationTaxIdValidationService({
      emFactory: () =>
        ({
          findOneOrFail: async () => ({ id: ORG, taxId: 'DE123456789', status: 'pending_verification', vatValidationOutcome: 'deferred' }),
          create: (_e: unknown, data: Record<string, unknown>) => data,
          persist: () => ({ flush: async () => undefined }),
          flush: async () => undefined,
        }) as unknown as EntityManager,
      vies: { validate: async () => ({ outcome: 'validated', legalName: null, address: null, errorKind: null }) } as unknown as VatValidator,
    });
    await expect(service.trigger(ORG, { providerHint: 'vies' })).resolves.toBeDefined();
  });
});
