import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, normalizeTaxId, type OrganizationRecord } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { RelatedPayerRequestService, type RequestServiceDeps } from './request-service.js';

/**
 * Issue #3292, review of #3335 — a buyer's payer request (and a payer's invitation) naming a Polish
 * tax ID whose last digit does not match is refused when it is filed, from what was sent alone:
 * before the daily limit counts it and before the tax ID is looked up, so the reply is the same
 * whatever company holds that number. A bare ten digits is Polish when the sender's Organization is
 * registered in Poland. Synthetic ids: `1234567890` fails, `5260000005` passes.
 */
const SENDER = '00000000-0000-4000-8000-0000000000a1';
const HOLDER = '00000000-0000-4000-8000-0000000000b1';

function harness(options: { senderCountry?: string; holds?: boolean } = {}) {
  const steps: string[] = [];
  const org = (id: string, country: string) =>
    ({ id, status: 'active', registeredAddress: { country } }) as unknown as OrganizationRecord;
  const deps = {
    emFactory: () =>
      ({
        count: async () => {
          steps.push('daily limit');
          return 0;
        },
      }) as unknown as EntityManager,
    commandBus: {
      run: async () => {
        steps.push('create');
        return { id: 'request-1' };
      },
    } as unknown as CommandBus,
    organizations: {
      findByIds: async (ids: readonly string[]) => ids.map((id) => org(id, options.senderCountry ?? 'PL')),
      findByTaxId: async () => {
        steps.push('lookup');
        return options.holds ? [org(HOLDER, 'PL')] : [];
      },
    },
    permissions: { rolesHolding: async () => [] },
    customerAccounts: { listByOrganization: async () => [] },
    settings: async () => ({ approvalMode: 'operator', unregisteredMode: 'operator', ttlDays: 14, dailyLimit: 5 }),
    timeZone: async () => 'Europe/Warsaw',
    onLinksChanged: async () => undefined,
  } as unknown as RequestServiceDeps;
  return { service: new RelatedPayerRequestService(deps), steps };
}

const sender = { organizationId: SENDER, customerAccountId: 'acc', salesChannelId: 'channel', language: 'en' };
const body = (taxId: string) => ({ taxId: normalizeTaxId(taxId), contactEmail: 'payer@example.com' });

async function refusal(promise: Promise<unknown>): Promise<HttpError | null> {
  return promise.then(
    () => null,
    (e: unknown) => e as HttpError,
  );
}

describe('RelatedPayerRequestService.create — the check digit of a Polish tax ID', () => {
  it.each([
    ['no company holds it', false, 'buyer_request'],
    ['a company holds it', true, 'buyer_request'],
    ['a payer invites, no company holds it', false, 'payer_invitation'],
    ['a payer invites, a company holds it', true, 'payer_invitation'],
  ] as const)('refuses a wrong last digit with one 422 on taxId when %s, before the limit and the lookup', async (_, holds, direction) => {
    for (const taxId of ['PL 123-456-78-90', '123-456-78-90']) {
      const h = harness({ holds });
      const err = await refusal(h.service.create(sender, body(taxId), direction));
      expect(err).toBeInstanceOf(HttpError);
      expect({ status: err!.statusCode, code: err!.code, message: err!.message, details: err!.details }).toEqual({
        status: 422,
        code: ERROR_CODES.RELATED_PAYER_TAX_ID_INVALID,
        message: 'Check the tax ID: the last digit does not match.',
        details: { field: 'taxId', problem: 'tax_id_checksum' },
      });
      expect(h.steps).toEqual([]);
    }
  });

  it('files a Polish tax ID whose last digit matches', async () => {
    const h = harness();
    await expect(h.service.create(sender, body('PL 526-000-00-05'))).resolves.toEqual({ id: 'request-1', state: 'pending' });
    expect(h.steps).toEqual(['daily limit', 'lookup', 'create']);
  });

  it('leaves another country’s id alone, and bare digits from a sender registered outside Poland', async () => {
    await expect(harness().service.create(sender, body('DE123456789'))).resolves.toMatchObject({ state: 'pending' });
    await expect(harness({ senderCountry: 'DE' }).service.create(sender, body('1234567890'))).resolves.toMatchObject({
      state: 'pending',
    });
  });
});
