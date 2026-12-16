// CountryService — feature 017 / T025.
//
// Owns the platform-wide Country registry. Same invariants as the legacy
// LanguageService / CurrencyService (default rotation, at-least-one-active,
// default-cannot-be-deactivated, immutable code on update) plus FK
// protection on hard-delete that scans every consumer table named in
// data-model.md (addresses, taxes, warehouses, organizations registered
// address JSONB) — through `countryReferenceRegistry` since feature 077's D-87
// drain, where the scan used to be raw SQL naming those four tables directly.
//
// Every write runs as a Command (issue #2474, `../commands/country.commands.ts`),
// which checks those invariants on its own transaction; the Command Bus records
// the write's one audit entry. The dictionary cache is told after the commit.

import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  DictionaryReference,
  DictionaryReferenceRegistryPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { Country } from '../entities/country.entity.js';
import {
  makeCreateCountryCommand,
  makeRemoveCountryCommand,
  makeSetDefaultCountryCommand,
  makeUpdateCountryCommand,
  type CreateCountryInput,
  type UpdateCountryInput,
} from '../commands/country.commands.js';

export type { CreateCountryInput, UpdateCountryInput } from '../commands/country.commands.js';

export class CountryService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Issue #2474 — runs the `country.*` Commands, which record each write's audit entry. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    private readonly invalidateDictionaryCache?: () => Promise<void>,
    /**
     * Resolved per call rather than captured: the registry is a singleton this
     * module owns, but the accessor keeps the constructor honest for the tests
     * that build the service without one.
     */
    private readonly referenceRegistry?: () => DictionaryReferenceRegistryPort,
  ) {}

  async list(): Promise<Country[]> {
    const em = this.emFactory();
    return em.find(Country, {}, { orderBy: { sortOrder: 'asc', label: 'asc' } });
  }

  async listActive(): Promise<Country[]> {
    const em = this.emFactory();
    return em.find(
      Country,
      { isActive: true },
      { orderBy: { sortOrder: 'asc', label: 'asc' } },
    );
  }

  async getDefault(): Promise<Country | null> {
    const em = this.emFactory();
    return em.findOne(Country, { isDefault: true });
  }

  async getByCode(code: string): Promise<Country | null> {
    const em = this.emFactory();
    return em.findOne(Country, { code });
  }

  /** Runs `country.create`. */
  async create(input: CreateCountryInput): Promise<Country> {
    const row = await this.commandBus.run(makeCreateCountryCommand(input));
    await this.invalidateDictionaryCache?.();
    return row;
  }

  /** Runs `country.update`. */
  async update(code: string, input: UpdateCountryInput): Promise<Country> {
    const row = await this.commandBus.run(makeUpdateCountryCommand(code, input));
    await this.invalidateDictionaryCache?.();
    return row;
  }

  /**
   * Runs `country.set_default`: the previous default is demoted and `code`
   * promoted on one transaction, with one entry about `code`. A country that
   * already is the default is returned as it is, and nothing is recorded.
   */
  async setDefault(code: string): Promise<Country> {
    const { country, changed } = await this.commandBus.run(makeSetDefaultCountryCommand(code));
    if (changed) await this.invalidateDictionaryCache?.();
    return country;
  }

  /**
   * Every consumer reference to `code` (feature 077, D-87).
   *
   * Three hand-written `count(*)` statements over `addresses`, `taxes` and
   * `organizations` used to live here, and a comment explaining that
   * `warehouses` was skipped because its country sits inside a JSONB column and
   * "covering that path requires a separate scan that v1 defers". The scan is
   * `inventory`'s to write and it writes it: the descriptor it contributes
   * answers the same question about its own table, so the gap closed as a side
   * effect of moving the question to the module that can answer it.
   */
  async countDependents(code: string): Promise<DictionaryReference[]> {
    const registry = this.referenceRegistry?.();
    return registry ? registry.countReferences(code) : [];
  }

  /** Runs `country.delete`. */
  async remove(code: string): Promise<void> {
    await this.commandBus.run(
      makeRemoveCountryCommand({ countDependents: (c) => this.countDependents(c) }, code),
    );
    await this.invalidateDictionaryCache?.();
  }
}
