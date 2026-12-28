import { describe, expectTypeOf, it } from 'vitest';
import type { AggregateCommandOptions, BuyerSelfServiceCallGrant, CustomFieldMerge } from './aggregate-ports.js';
import type {
  CustomerAccountCommandPort,
  CustomerAccountCreateInput,
  CustomerAccountProfilePatch,
  CustomerAccountReadPort,
  CustomerAccountRecord,
  CustomerAccountStandaloneCreateInput,
} from './customer-accounts.js';

/**
 * `specs/186-aggregate-ports/` T046 (issue #1822) — the CustomerAccount
 * aggregate port's published shape: one method per operation of
 * `contracts/customer-account-command-port.md`, each ending in the aggregate
 * ports' options, and the anonymisation work list on the read port.
 */
describe('CustomerAccountCommandPort (186 US3)', () => {
  it('declares the operations of the CustomerAccount aggregate, and no membership move', () => {
    expectTypeOf<keyof CustomerAccountCommandPort>().toEqualTypeOf<
      | 'create'
      | 'createStandalone'
      | 'updateProfile'
      | 'block'
      | 'unblock'
      | 'softDelete'
      | 'restore'
      | 'setCustomerGroup'
      | 'setCustomFieldValues'
      | 'setSubtreeRollup'
      | 'promoteToOrganizationAdmin'
      | 'markEmailVerified'
      | 'changeRole'
      | 'setPreferredLanguage'
      | 'removeMember'
      | 'anonymize'
      | 'recordHistoryRedaction'
    >();
  });

  it('takes the named inputs, without an actor', () => {
    // `specs/189-command-middleware/` D-296.15 (issue #2207) — a buyer's own
    // create is claimed with the caller's grant, in the options of both
    // methods alike.
    expectTypeOf<CustomerAccountCommandPort['create']>().toEqualTypeOf<
      (
        input: CustomerAccountCreateInput,
        options?: AggregateCommandOptions & { readonly buyerSelfService?: BuyerSelfServiceCallGrant },
      ) => Promise<CustomerAccountRecord>
    >();
    // `specs/193-admin-form-extensions/` D-300.10 as amended — the storefront caller's claim.
    expectTypeOf<CustomerAccountCommandPort['createStandalone']>().toEqualTypeOf<
      (
        input: CustomerAccountStandaloneCreateInput,
        options?: AggregateCommandOptions & { readonly buyerSelfService?: BuyerSelfServiceCallGrant },
      ) => Promise<CustomerAccountRecord>
    >();
    expectTypeOf<CustomerAccountCommandPort['updateProfile']>().toEqualTypeOf<
      (id: string, patch: CustomerAccountProfilePatch, options?: AggregateCommandOptions) => Promise<CustomerAccountRecord>
    >();
    expectTypeOf<CustomerAccountCommandPort['block']>().toEqualTypeOf<
      (
        id: string,
        input: { readonly reason?: string | null },
        options?: AggregateCommandOptions,
      ) => Promise<CustomerAccountRecord>
    >();
    expectTypeOf<CustomerAccountCommandPort['softDelete']>().toEqualTypeOf<
      (id: string, options?: AggregateCommandOptions) => Promise<CustomerAccountRecord>
    >();
    expectTypeOf<CustomerAccountCommandPort['removeMember']>().toEqualTypeOf<
      (id: string, options?: AggregateCommandOptions) => Promise<void>
    >();
  });

  it('no longer takes a bare true as the buyer-self-service claim (189 D-296.15)', () => {
    const port = {} as CustomerAccountCommandPort;
    const standalone = { email: 'a@b.test', password: 'x', firstName: 'A', lastName: 'B' } as CustomerAccountStandaloneCreateInput;
    const member = {
      organizationId: 'o',
      email: 'a@b.test',
      password: 'x',
      firstName: 'A',
      lastName: 'B',
      organizationRoleId: 'r',
    } satisfies CustomerAccountCreateInput;
    // Type-level only: neither call runs.
    const calls = () => {
      // @ts-expect-error — the boolean was removed by the sanctioned break D-296.15.
      void port.createStandalone(standalone, { buyerSelfService: true });
      // @ts-expect-error — so it was from the create options …
      void port.create(member, { buyerSelfService: true });
      // @ts-expect-error — … and from the create input, which no longer carries a claim.
      void port.create({ ...member, buyerSelfService: true } satisfies CustomerAccountCreateInput);
    };
    expectTypeOf(calls).toBeFunction();
    expectTypeOf<'buyerSelfService'>().not.toMatchTypeOf<keyof CustomerAccountCreateInput>();
  });

  it('types the caller grant nominally: no hand-written shape is one', () => {
    expectTypeOf<{ readonly action: string; readonly moduleId: string }>().not.toMatchTypeOf<BuyerSelfServiceCallGrant>();
    expectTypeOf<BuyerSelfServiceCallGrant['action']>().toEqualTypeOf<string>();
    expectTypeOf<BuyerSelfServiceCallGrant['moduleId']>().toEqualTypeOf<string>();
  });

  it('takes the shared custom-field merge', () => {
    expectTypeOf<CustomerAccountCommandPort['setCustomFieldValues']>().toEqualTypeOf<
      (id: string, merge: CustomFieldMerge, options?: AggregateCommandOptions) => Promise<CustomerAccountRecord>
    >();
  });

  it('moves the anonymisation work list to the read port', () => {
    expectTypeOf<CustomerAccountReadPort['listDueForAnonymization']>().toEqualTypeOf<
      (cutoff: Date) => Promise<CustomerAccountRecord[]>
    >();
    expectTypeOf<CustomerAccountReadPort['hasDueForAnonymization']>().toEqualTypeOf<(cutoff: Date) => Promise<boolean>>();
  });

  it('lists the anonymized accounts whose history older redaction rules erased, and records the rules version (#3585)', () => {
    expectTypeOf<CustomerAccountReadPort['listDueForHistoryRedaction']>().toEqualTypeOf<
      (version: number, limit: number) => Promise<CustomerAccountRecord[]>
    >();
    expectTypeOf<CustomerAccountReadPort['hasDueForHistoryRedaction']>().toEqualTypeOf<(version: number) => Promise<boolean>>();
    expectTypeOf<CustomerAccountCommandPort['recordHistoryRedaction']>().toEqualTypeOf<
      (id: string, version: number, options?: AggregateCommandOptions) => Promise<CustomerAccountRecord>
    >();
  });
});
