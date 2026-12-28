import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { FilterQuery } from '@mikro-orm/core';
import {
  DictionaryReferenceError,
  ERROR_CODES,
  dispatchValidatorMode,
  type DictionaryValidator,
  isUuidShape,
  type CreateAddressInput,
  type UpdateAddressInput,
  type UpdateAddressOptions,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { Address } from '../entities/address.entity.js';
import {
  makeCreateAddressCommand,
  makeDeleteAddressCommand,
  makeUpdateAddressCommand,
} from '../commands/address.commands.js';

/** What an anonymized address's personal fields read (OD-7). */
const ANONYMIZED = '-';

/**
 * AddressService (T120).
 *
 * `setDefault` is atomic — it clears any prior `is_default=true` address of the
 * same (organization, kind), then sets the new default, inside one transaction.
 * The partial unique index on addresses prevents two defaults from coexisting
 * even under concurrent callers.
 *
 * The three writes are Commands (issue #2474): the Command Bus runs each one and
 * records its one audit entry in the write's own transaction. They are a buyer's
 * on the storefront, an administrator's or an API key's inline address on an
 * order, and `customers`' address book retirement, whose system scope records
 * no actor.
 */
export class AddressService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly dictionaryValidator: DictionaryValidator | undefined,
    /** Issue #2474 — runs the create, update and delete Commands, which record each write's audit entry. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    /** Records `anonymizeForOrganization`'s system-initiated `address.anonymized` entries. */
    private readonly auditLog?: AuditPort,
  ) {}

  async list(organizationId: string, kind?: 'delivery' | 'billing'): Promise<Address[]> {
    if (!isUuidShape(organizationId)) return [];
    const em = this.emFactory();
    const where: Record<string, unknown> = { organizationId, deletedAt: null };
    if (kind) where['kind'] = kind;
    return em.find(Address, where, { orderBy: { isDefault: 'desc', createdAt: 'asc' } });
  }

  /**
   * Runs `address.create`. The country is checked before the Command runs; a
   * refused one writes and records nothing.
   */
  async createAddress(organizationId: string, input: CreateAddressInput): Promise<Address> {
    await this.validateCountry(input.country, 'create-or-change');
    return this.commandBus.run(makeCreateAddressCommand(organizationId, input, randomUUID()));
  }

  /**
   * Runs `address.update`. An address the Organization does not hold, or a
   * country the dictionary refuses, is refused and records nothing. So is an
   * address changed since `options.expectedUpdatedAt` (409).
   */
  async updateAddress(
    organizationId: string,
    addressId: string,
    patch: UpdateAddressInput,
    options: UpdateAddressOptions = {},
  ): Promise<Address> {
    if (!isUuidShape(addressId)) throw notFound();
    return this.commandBus.run(
      makeUpdateAddressCommand(
        {
          validateCountry: (stored, next) => this.validateCountry(next, dispatchValidatorMode(stored, next)),
          notFound,
          versionConflict,
        },
        organizationId,
        addressId,
        patch,
        options.expectedUpdatedAt,
      ),
    );
  }

  /** Runs `address.delete`. An address the Organization does not hold is refused (404) and records nothing. */
  async deleteAddress(organizationId: string, addressId: string): Promise<void> {
    if (!isUuidShape(addressId)) throw notFound();
    await this.commandBus.run(makeDeleteAddressCommand({ notFound }, organizationId, addressId));
  }

  /**
   * Clear **and** blank every address of the Organization
   * (`specs/173-b2c-address-book-merge/` OD-7) — the retention sweep's call
   * for a personal Organization it has just anonymized. The personal fields
   * become `'-'`, the phone `null`, the default flag `false`; the country stays
   * (as it does on the Organization's registered address) and the row is
   * soft-deleted. One `address.anonymized` entry per row, with a null actor and
   * no personal data, in the same transaction as the scrub. Order snapshots are
   * copies on `orders`' rows and are not touched. Answers the number of rows.
   *
   * **Every row, the soft-deleted ones included (issue #927).** An address the
   * customer deleted before the sweep reached them still holds the street, the
   * phone and the name, so it is blanked too; it keeps its own `deletedAt`,
   * and its entry says `wasDeleted: true`. A row is selected only while some
   * part of the scrub is missing from it ({@link anonymizationResidue}), so a
   * repeat call scrubs and records nothing.
   */
  async anonymizeForOrganization(organizationId: string): Promise<number> {
    const em = this.emFactory();
    return em.transactional(async (txEm) => {
      const rows = await txEm.find(Address, { organizationId, ...anonymizationResidue() });
      const now = new Date();
      for (const address of rows) {
        const wasDeleted = address.deletedAt != null;
        // command-coverage-ignore: the retention sweep's system-initiated scrub,
        // audited below with the null actor that fact deserves.
        address.recipientName = ANONYMIZED;
        address.street = ANONYMIZED;
        address.city = ANONYMIZED;
        address.postalCode = ANONYMIZED;
        address.phone = null;
        address.isDefault = false;
        address.deletedAt ??= now;
        this.auditLog?.recordWithin(txEm, {
          actorAdminUserId: null,
          action: 'address.anonymized',
          objectType: 'address',
          objectId: address.id,
          stateBefore: { kind: address.kind, wasDeleted },
          stateAfter: { anonymizedAt: now.toISOString() },
        });
      }
      await txEm.flush();
      return rows.length;
    });
  }

  private async validateCountry(
    country: string,
    mode: 'create-or-change' | 'unchanged',
  ): Promise<void> {
    if (!this.dictionaryValidator) return;
    try {
      await this.dictionaryValidator.validateCountryCode(country, mode);
    } catch (err) {
      if (err instanceof DictionaryReferenceError) {
        throw new HttpError(
          409,
          err.code,
          err.code === 'DICTIONARY_ENTRY_INACTIVE'
            ? `Country code ${err.entryCode} is no longer available for new entries.`
            : `Country code ${err.entryCode} is not recognised.`,
          [{ path: 'country', issue: err.code }],
        );
      }
      throw err;
    }
  }
}

/**
 * The rows {@link AddressService.anonymizeForOrganization} still has work on:
 * any field of the scrub not yet written, `deletedAt` included (issue #927).
 * The negation of a fully scrubbed row, as a filter over this module's own
 * table; a field added to the scrub is added here, or a row missing only that
 * field is never selected again. Built per call: the ORM may rewrite a filter
 * object it is handed.
 */
export function anonymizationResidue(): { $or: Array<FilterQuery<Address>> } {
  return {
    $or: [
      { deletedAt: null },
      { recipientName: { $ne: ANONYMIZED } },
      { street: { $ne: ANONYMIZED } },
      { city: { $ne: ANONYMIZED } },
      { postalCode: { $ne: ANONYMIZED } },
      { phone: { $ne: null } },
      { isDefault: true },
    ],
  };
}

function notFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Address not found.');
}

function versionConflict(): HttpError {
  return new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'The address was changed since it was read.');
}
