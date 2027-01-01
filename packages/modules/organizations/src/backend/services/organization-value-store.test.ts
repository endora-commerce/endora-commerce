import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Organization } from '../entities/organization.entity.js';
import {
  organizationValues,
  recordOrganizationValueChange,
} from './organization-value-store.js';

/** The platform's limits of a kept value (`changedRecordValues`). */
const RECORD_VALUE_TEXT_MAX = 500;
const RECORD_VALUE_LIST_MAX = 50;

/** Issue #1031 — what a row of the Organization's value store keeps of one write. */

const ORG = '00000000-0000-4000-8000-0000001031a1';

function organization(over: Partial<Organization> = {}): Organization {
  return {
    id: ORG,
    name: 'Acme',
    taxId: 'PL5260250995',
    vatStatus: 'vat_payer',
    orderConfirmationEmails: ['a@acme.example'],
    fulfilmentStrategy: null,
    fulfilmentStrategyWarehouseOrder: null,
    customFieldValues: { tier: 'gold', region: 'north' },
    legalName: 'Acme sp. z o.o.',
    registeredAddress: { street: 'ul. Prosta 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
    ...over,
  } as unknown as Organization;
}

async function record(write: (org: Organization) => void, start: Partial<Organization> = {}) {
  const rows: Array<Record<string, unknown>> = [];
  const em = {
    execute: async (_sql: string, [id, organizationId, was, is]: string[]) =>
      void rows.push({ id, organizationId, before: JSON.parse(was!), after: JSON.parse(is!) }),
  } as unknown as EntityManager;
  const org = organization(start);
  const before = organizationValues(org);
  write(org);
  const answer = await recordOrganizationValueChange(em, ORG, before, organizationValues(org));
  return { rows, answer };
}

describe("the Organization's value store", () => {
  it('keeps the changed values only, either side, and answers the row’s id', async () => {
    const { rows, answer } = await record((org) => {
      org.name = 'Acme Trade';
      org.vatStatus = 'vat_exempt';
      org.customFieldValues = { ...org.customFieldValues, tier: 'platinum' };
    });
    expect(answer).toEqual({ valueChangeId: rows[0]!['id'] });
    expect(rows).toEqual([
      {
        id: expect.any(String),
        organizationId: ORG,
        before: { name: 'Acme', vatStatus: 'vat_payer', customFieldValues: { tier: 'gold' } },
        after: { name: 'Acme Trade', vatStatus: 'vat_exempt', customFieldValues: { tier: 'platinum' } },
      },
    ]);
  });

  it('writes nothing when nothing it keeps has changed: a legal name, an address and the recipients are names only', async () => {
    const { rows, answer } = await record((org) => {
      org.legalName = 'Acme S.A.';
      org.registeredAddress = { ...org.registeredAddress, city: 'Gdynia' };
      org.orderConfirmationEmails = ['b@acme.example'];
    });
    expect(answer).toEqual({});
    expect(rows).toEqual([]);
  });

  it('is not changed by a value written in place after it was read', async () => {
    const { rows } = await record(
      (org) => {
        (org.customFieldValues as { tags: string[] }).tags.push('new');
        org.fulfilmentStrategyWarehouseOrder!.push('W2');
      },
      { customFieldValues: { tags: ['old'] }, fulfilmentStrategyWarehouseOrder: ['W1'] },
    );
    expect(rows[0]).toMatchObject({
      before: { fulfilmentStrategyWarehouseOrder: ['W1'], customFieldValues: { tags: ['old'] } },
      after: { fulfilmentStrategyWarehouseOrder: ['W1', 'W2'], customFieldValues: { tags: ['old', 'new'] } },
    });
  });

  it('shortens a long text and a long list, and says so', async () => {
    const { rows } = await record((org) => {
      org.customFieldValues = { tier: 'x'.repeat(RECORD_VALUE_TEXT_MAX + 1), region: 'north' };
      org.fulfilmentStrategyWarehouseOrder = Array.from({ length: RECORD_VALUE_LIST_MAX + 1 }, (_, i) => `W${i}`);
    });
    const after = rows[0]!['after'] as Record<string, Record<string, unknown>>;
    expect(after['customFieldValues']!['tier']).toEqual({ shortened: true, value: 'x'.repeat(RECORD_VALUE_TEXT_MAX) });
    expect(after['fulfilmentStrategyWarehouseOrder']).toMatchObject({ shortened: true });
    expect(after['fulfilmentStrategyWarehouseOrder']!['value']).toHaveLength(RECORD_VALUE_LIST_MAX);
  });

  it('never cuts a character in half, which the database would refuse', async () => {
    const { rows } = await record((org) => {
      org.customFieldValues = { tier: `${'x'.repeat(RECORD_VALUE_TEXT_MAX - 1)}🙂 and more`, region: 'north' };
    });
    const after = rows[0]!['after'] as { customFieldValues: { tier: { value: string } } };
    expect(after.customFieldValues.tier.value).toBe('x'.repeat(RECORD_VALUE_TEXT_MAX - 1));
  });

  it('keeps no pair it could not tell apart: a change past the cut stays a name', async () => {
    const long = 'x'.repeat(RECORD_VALUE_TEXT_MAX);
    const { rows, answer } = await record((org) => void (org.customFieldValues = { tier: `${long} new` }), {
      customFieldValues: { tier: `${long} old` },
    });
    expect(answer).toEqual({});
    expect(rows).toEqual([]);
  });

  it('keeps no Page Builder content, whether it arrives, changes or goes', async () => {
    const page = { root: { props: {} }, content: [{ type: 'Text', props: { text: 'SECRET' } }] };
    for (const [was, is] of [
      [undefined, page],
      [page, { ...page, content: [] }],
      [page, undefined],
    ]) {
      const { rows, answer } = await record((org) => void (org.customFieldValues = { ...(is ? { guide: is } : {}) }), {
        customFieldValues: { ...(was ? { guide: was } : {}) },
      });
      expect(answer).toEqual({});
      expect(rows).toEqual([]);
    }
  });
});
