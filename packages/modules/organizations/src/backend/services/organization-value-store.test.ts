import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Organization } from '../entities/organization.entity.js';
import {
  HISTORY_LIST_MAX,
  HISTORY_TEXT_MAX,
  organizationValues,
  recordOrganizationValueChange,
} from './organization-value-store.js';

/** Issue #1031 — what a row of the Organization's value store keeps of one write. */

const ORG = '00000000-0000-4000-8000-0000001031a1';
const ROW = '00000000-0000-4000-8000-0000001031b1';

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

function record(write: (org: Organization) => void, start: Partial<Organization> = {}) {
  const rows: Array<Record<string, unknown>> = [];
  const em = {
    create: (_entity: unknown, data: Record<string, unknown>) => ({ id: ROW, ...data }),
    persist: (row: Record<string, unknown>) => void rows.push(row),
  } as unknown as EntityManager;
  const org = organization(start);
  const before = organizationValues(org);
  write(org);
  const answer = recordOrganizationValueChange(em, ORG, before, organizationValues(org));
  return { rows, answer };
}

describe("the Organization's value store", () => {
  it('keeps the changed values only, either side, and answers the row’s id', () => {
    const { rows, answer } = record((org) => {
      org.name = 'Acme Trade';
      org.vatStatus = 'vat_exempt';
      org.customFieldValues = { ...org.customFieldValues, tier: 'platinum' };
    });
    expect(answer).toEqual({ valueChangeId: ROW });
    expect(rows).toEqual([
      {
        id: ROW,
        organizationId: ORG,
        before: { name: 'Acme', vatStatus: 'vat_payer', customFieldValues: { tier: 'gold' } },
        after: { name: 'Acme Trade', vatStatus: 'vat_exempt', customFieldValues: { tier: 'platinum' } },
      },
    ]);
  });

  it('writes nothing when nothing it keeps has changed: a legal name and an address are names only', () => {
    const { rows, answer } = record((org) => {
      org.legalName = 'Acme S.A.';
      org.registeredAddress = { ...org.registeredAddress, city: 'Gdynia' };
    });
    expect(answer).toEqual({});
    expect(rows).toEqual([]);
  });

  it('is not changed by a value written in place after it was read', () => {
    const { rows } = record(
      (org) => {
        (org.customFieldValues as { tags: string[] }).tags.push('new');
        org.orderConfirmationEmails.push('b@acme.example');
      },
      { customFieldValues: { tags: ['old'] } },
    );
    expect(rows[0]).toMatchObject({
      before: { orderConfirmationEmails: ['a@acme.example'], customFieldValues: { tags: ['old'] } },
      after: { orderConfirmationEmails: ['a@acme.example', 'b@acme.example'], customFieldValues: { tags: ['old', 'new'] } },
    });
  });

  it('shortens a long text and a long list, and says so', () => {
    const { rows } = record((org) => {
      org.customFieldValues = { tier: 'x'.repeat(HISTORY_TEXT_MAX + 1), region: 'north' };
      org.orderConfirmationEmails = Array.from({ length: HISTORY_LIST_MAX + 1 }, (_, i) => `${i}@acme.example`);
    });
    const after = rows[0]!['after'] as Record<string, Record<string, unknown>>;
    expect(after['customFieldValues']!['tier']).toEqual({ shortened: true, value: 'x'.repeat(HISTORY_TEXT_MAX) });
    expect(after['orderConfirmationEmails']).toMatchObject({ shortened: true });
    expect(after['orderConfirmationEmails']!['value']).toHaveLength(HISTORY_LIST_MAX);
  });

  it('never cuts a character in half, which the database would refuse', () => {
    const { rows } = record((org) => {
      org.customFieldValues = { tier: `${'x'.repeat(HISTORY_TEXT_MAX - 1)}🙂 and more`, region: 'north' };
    });
    const after = rows[0]!['after'] as { customFieldValues: { tier: { value: string } } };
    expect(after.customFieldValues.tier.value).toBe('x'.repeat(HISTORY_TEXT_MAX - 1));
  });

  it('keeps no pair it could not tell apart: a change past the cut stays a name', () => {
    const long = 'x'.repeat(HISTORY_TEXT_MAX);
    const { rows, answer } = record((org) => void (org.customFieldValues = { tier: `${long} new` }), {
      customFieldValues: { tier: `${long} old` },
    });
    expect(answer).toEqual({});
    expect(rows).toEqual([]);
  });

  it('keeps no Page Builder content, whether it arrives, changes or goes', () => {
    const page = { root: { props: {} }, content: [{ type: 'Text', props: { text: 'SECRET' } }] };
    for (const [was, is] of [
      [undefined, page],
      [page, { ...page, content: [] }],
      [page, undefined],
    ]) {
      const { rows, answer } = record((org) => void (org.customFieldValues = { ...(is ? { guide: is } : {}) }), {
        customFieldValues: { ...(was ? { guide: was } : {}) },
      });
      expect(answer).toEqual({});
      expect(rows).toEqual([]);
    }
  });
});
