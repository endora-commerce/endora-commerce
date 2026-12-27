import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CreateAddressInput, UpdateAddressInput } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { Address } from '../entities/address.entity.js';
import { addressCreatedAuditState, addressUpdatedAuditState, addressValues } from '../services/address-audit-state.js';

/**
 * The Organization address Commands (issue #2474, Constitution XIII).
 * `AddressService.createAddress`, `updateAddress` and `deleteAddress` run
 * `address.create`, `address.update` and `address.delete`; the Command Bus
 * records each write's one audit entry, with the actor it derives from the
 * ambient context, in the write's own transaction.
 *
 * The action names, the object and the recorded state are the ones the service
 * wrote by hand before. An `Address` is `@OrgScoped`, so the state is names only
 * (`address-audit-state.ts`, `specs/conventions/audit-state.md`): the kind and
 * the names of the fields that changed, never a value and never the
 * Organization.
 */
export const ADDRESS_OBJECT_TYPE = 'address';
export const ADDRESS_CREATE_ACTION = 'address.create';
export const ADDRESS_UPDATE_ACTION = 'address.update';
export const ADDRESS_DELETE_ACTION = 'address.delete';

/** A new default demotes the Organization's current default of the same kind. */
async function demoteDefault(em: EntityManager, organizationId: string, kind: Address['kind']): Promise<void> {
  await em.nativeUpdate(Address, { organizationId, kind, isDefault: true, deletedAt: null }, { isDefault: false });
}

/**
 * `address.create` — adds an address to the Organization's book. The country
 * is validated by the caller before the Command runs.
 *
 * @param rowId the new address's id, chosen before the Command runs so the
 *   entry is recorded against it.
 */
export function makeCreateAddressCommand(
  organizationId: string,
  values: CreateAddressInput,
  rowId: string,
): Command<Address> {
  return {
    action: ADDRESS_CREATE_ACTION,
    objectType: ADDRESS_OBJECT_TYPE,
    objectId: rowId,
    run: async ({ em }) => {
      if (values.isDefault) await demoteDefault(em, organizationId, values.kind);
      const address = em.create(Address, {
        id: rowId,
        organizationId,
        kind: values.kind,
        recipientName: values.recipientName,
        street: values.street,
        city: values.city,
        postalCode: values.postalCode,
        country: values.country.toUpperCase(),
        ...(values.phone ? { phone: values.phone } : {}),
        isDefault: values.isDefault ?? false,
      });
      em.persist(address);
      await em.flush();
      return { result: address, before: null, after: addressCreatedAuditState(address) };
    },
  };
}

export interface AddressUpdateDeps {
  /** Judges a changed country against the dictionary, given the stored one. */
  validateCountry(stored: string, next: string): Promise<void>;
  notFound(): Error;
  versionConflict(): Error;
}

/**
 * `address.update` — patches an address of the Organization's book. An address
 * the Organization does not hold, or a country the dictionary refuses, is
 * refused inside the Command, so a refusal writes and records nothing.
 *
 * The row is read locked, so `expectedUpdatedAt` is compared with the version
 * this Command writes over and no other write can come between the two. A
 * default taken away by {@link demoteDefault} leaves `updatedAt` as it was: the
 * editor of the former default is not refused for another address's change.
 */
export function makeUpdateAddressCommand(
  deps: AddressUpdateDeps,
  organizationId: string,
  addressId: string,
  patch: UpdateAddressInput,
  expectedUpdatedAt?: Date,
): Command<Address> {
  return {
    action: ADDRESS_UPDATE_ACTION,
    objectType: ADDRESS_OBJECT_TYPE,
    objectId: addressId,
    run: async ({ em }) => {
      const address = await em.findOne(
        Address,
        { id: addressId, organizationId, deletedAt: null },
        { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true },
      );
      if (!address) throw deps.notFound();
      if (expectedUpdatedAt !== undefined && address.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
        throw deps.versionConflict();
      }
      if (patch.isDefault === true && !address.isDefault) await demoteDefault(em, organizationId, address.kind);
      if (patch.country !== undefined) await deps.validateCountry(address.country, patch.country);
      const before = addressValues(address);
      if (patch.recipientName !== undefined) address.recipientName = patch.recipientName;
      if (patch.street !== undefined) address.street = patch.street;
      if (patch.city !== undefined) address.city = patch.city;
      if (patch.postalCode !== undefined) address.postalCode = patch.postalCode;
      if (patch.country !== undefined) address.country = patch.country.toUpperCase();
      if (patch.phone !== undefined) address.phone = patch.phone;
      if (patch.isDefault !== undefined) address.isDefault = patch.isDefault;
      await em.flush();
      return { result: address, before: null, after: addressUpdatedAuditState(before, address) };
    },
  };
}

/**
 * `address.delete` — soft-deletes an address of the Organization's book. An
 * address the Organization does not hold is refused inside the Command (404),
 * so a refusal writes and records nothing.
 */
export function makeDeleteAddressCommand(
  deps: { notFound(): Error },
  organizationId: string,
  addressId: string,
): Command<void> {
  return {
    action: ADDRESS_DELETE_ACTION,
    objectType: ADDRESS_OBJECT_TYPE,
    objectId: addressId,
    run: async ({ em }) => {
      const address = await em.findOne(Address, { id: addressId, organizationId, deletedAt: null });
      if (!address) throw deps.notFound();
      // ADDRESS_IN_USE check lives with the orders module (US2 T142) — the Order
      // entity there references addresses via snapshot, so a true "in-use" block
      // must query the Orders table. For now we soft-delete.
      address.deletedAt = new Date();
      await em.flush();
      return { result: undefined, before: { kind: address.kind }, after: null };
    },
  };
}
