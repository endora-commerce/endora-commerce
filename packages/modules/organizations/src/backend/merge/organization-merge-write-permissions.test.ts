import { describe, expect, it } from 'vitest';
import { ORGANIZATION_MERGE_FIELD_CODES, type RecordMergePreview } from '@endora-commerce/contracts';
import type { CommandActor } from '@endora-commerce/platform/commands';
import type { FieldWritePermissionReader } from '@endora-commerce/platform/kernel';
import { mergedSurvivorFields, type MergeableOrganization } from './organization-merge-rules.js';
import { MERGE_FIELD_SET_KEYS, withWritableFields } from './organization-merge-write-permissions.js';

/**
 * `specs/193-admin-form-extensions/` T107 (issue #2094): the merge preview
 * says, per offered field, whether the requesting administrator may change it,
 * so the merge screen locks a choice the start would refuse `403
 * FIELD_WRITE_FORBIDDEN`. The answer is the field-rule check's own, asked of
 * the form registry over the field-set keys that taking the duplicate's value
 * would change.
 */

const S = '00000000-0000-4000-8000-0000002094a1';
const L = '00000000-0000-4000-8000-0000002094a2';

function org(id: string, over: Partial<MergeableOrganization> = {}): MergeableOrganization {
  return {
    id,
    name: `Org ${id.slice(-2)}`,
    legalName: null,
    taxId: `PL${id.slice(-6)}`,
    vatStatus: 'vat_payer',
    registeredAddress: { street: 'Main 1', city: 'Warsaw', postalCode: '00-001', country: 'PL' },
    customerGroupId: null,
    creditInheritanceMode: null,
    fulfilmentStrategy: null,
    fulfilmentStrategyWarehouseOrder: null,
    orderConfirmationEmails: [],
    customFieldValues: {},
    status: 'active',
    isPersonal: false,
    parentId: null,
    path: `/${id}/`,
    deletedAt: null,
    mergedIntoOrganizationId: null,
    ...over,
  };
}

const admin: CommandActor = { actorAdminUserId: 'admin-1', impersonatedCustomerAccountId: null, actorCustomerAccountId: null, kind: 'admin' };

function preview(codes: readonly string[]): RecordMergePreview {
  return {
    refusals: [],
    fields: codes.map((code) => ({ code, survivor: 's', loser: 'l', default: 'survivor' as const })),
    customFields: [],
    participants: [],
    incomplete: [],
  };
}

/** A reader that forbids `forbidden` and records what it was asked. */
function reader(forbidden: readonly string[], asked: string[][] = []): FieldWritePermissionReader {
  return {
    forbiddenFields: async (setId, keys) => {
      expect(setId).toBe('organization');
      asked.push([...keys]);
      return keys.filter((key) => forbidden.includes(key)).map((key) => ({ key, permission: 'acme:guard', reason: 'missing-permission' as const }));
    },
  };
}

describe('MERGE_FIELD_SET_KEYS — what taking the duplicate’s value writes (193 T107)', () => {
  it('names, per offered field, exactly the field-set keys the shared outcome changes when the duplicate’s value is taken', () => {
    const survivor = org(S, { fulfilmentStrategy: 'default_first', fulfilmentStrategyWarehouseOrder: ['w1'] });
    const loser = org(L, {
      name: 'Other',
      legalName: 'Other Sp. z o.o.',
      vatStatus: 'vat_exempt',
      registeredAddress: { street: 'Side 2', city: 'Gdańsk', postalCode: '80-001', country: 'PL' },
      customerGroupId: '00000000-0000-4000-8000-0000002094a9',
      creditInheritanceMode: 'independent_default',
      fulfilmentStrategy: 'defined_order',
      fulfilmentStrategyWarehouseOrder: ['w2', 'w1'],
    });
    const kept = Object.fromEntries(ORGANIZATION_MERGE_FIELD_CODES.map((code) => [code, 'survivor' as const]));
    expect(mergedSurvivorFields(survivor, loser, kept).changed).toEqual([]);
    for (const code of ORGANIZATION_MERGE_FIELD_CODES) {
      const outcome = mergedSurvivorFields(survivor, loser, { ...kept, [code]: 'loser' });
      expect([...outcome.changed].sort(), code).toEqual([...MERGE_FIELD_SET_KEYS[code]].sort());
    }
  });
});

describe('withWritableFields (193 T107)', () => {
  it('marks a field not writable when a key it writes is forbidden, and every other field writable', async () => {
    const asked: string[][] = [];
    const answer = await withWritableFields(preview(['name', 'vatStatus', 'legalName']), reader(['vatStatus'], asked), admin);
    expect(answer.fields.map((field) => [field.code, field.writable])).toEqual([
      ['name', true],
      ['vatStatus', false],
      ['legalName', true],
    ]);
    // One question for every offered key; a field outside the field set asks nothing.
    expect(asked).toEqual([['name', 'vatStatus']]);
  });

  it('locks the fulfilment strategy when either of its two keys is forbidden', async () => {
    const answer = await withWritableFields(preview(['fulfilmentStrategy']), reader(['fulfilmentStrategyWarehouseOrder']), admin);
    expect(answer.fields[0]!.writable).toBe(false);
  });

  it('leaves the preview as it was, unjudged, with no reader or no actor', async () => {
    const source = preview(['vatStatus']);
    expect((await withWritableFields(source, undefined, admin)).fields[0]).not.toHaveProperty('writable');
    expect((await withWritableFields(source, reader(['vatStatus']), undefined)).fields[0]).not.toHaveProperty('writable');
  });

  it('asks nothing when no offered field is in the field set', async () => {
    const asked: string[][] = [];
    const answer = await withWritableFields(preview(['legalName', 'customerGroupId']), reader([], asked), admin);
    expect(asked).toEqual([]);
    expect(answer.fields.every((field) => field.writable === true)).toBe(true);
  });

  it('marks a code it does not know writable: the start is still the control', async () => {
    const answer = await withWritableFields(preview(['somethingNew']), reader(['somethingNew']), admin);
    expect(answer.fields[0]!.writable).toBe(true);
  });
});
