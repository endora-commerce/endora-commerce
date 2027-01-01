import type { EntityManager } from '@mikro-orm/postgresql';
import type { DictionaryReference, DictionaryReferenceRegistryPort } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { Currency } from '../entities/currency.entity.js';
import {
  makeCreateCurrencyCommand,
  makeDeleteCurrencyCommand,
  makeSetDefaultCurrencyCommand,
  makeUpdateCurrencyCommand,
  makeUpsertCurrencyCommand,
  type CurrencyCreateInput,
  type CurrencyUpdateInput,
  type CurrencyUpsertInput,
} from '../commands/currency.commands.js';

/**
 * CurrencyService — admin CRUD over the currencies pool.
 *
 * Originally introduced by feature 004 (T238 / FR-105) for the minimal
 * currencies table. Extended by feature 017 to cover the new columns
 * (`symbolPosition`, `decimalPlaces`) and the spec invariants:
 *
 *   - exactly one default at a time (partial unique index, transactional
 *     promote+demote).
 *   - at-least-one-active (the only active row cannot be deactivated).
 *   - default-cannot-be-deactivated.
 *   - FK-protected hard-delete: refused while any consumer references the
 *     currency (sales channels' default_currency + currencies JSONB,
 *     promotions, price_lists).
 *
 * Every write runs as a Command on the required `commandBus` (issue #2474,
 * Constitution XIII): the Command Bus records its one audit entry in the
 * write's own transaction, and the service writes none by hand. The
 * invariants are checked inside the Commands (`../commands/currency.commands.ts`),
 * so a refusal rolls the whole write back.
 */
export class CurrencyService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Issue #2474 — runs the `currency.*` Commands, which record each write's audit entry. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    private readonly invalidateDictionaryCache?: () => Promise<void>,
    /**
     * Resolved per call rather than captured: the registry is a singleton this
     * module owns, but the accessor keeps the constructor honest for the tests
     * that build the service without one.
     */
    private readonly referenceRegistry?: () => DictionaryReferenceRegistryPort,
  ) {}

  async list(): Promise<Currency[]> {
    const em = this.emFactory();
    return em.find(Currency, {}, { orderBy: { sortOrder: 'asc', code: 'asc' } });
  }

  async listActive(): Promise<Currency[]> {
    const em = this.emFactory();
    // `code` tiebreak keeps the order deterministic when several currencies
    // share a sortOrder (e.g. the seed default 0) — matches list() above.
    return em.find(Currency, { isActive: true }, { orderBy: { sortOrder: 'asc', code: 'asc' } });
  }

  async getDefault(): Promise<Currency | null> {
    const em = this.emFactory();
    return em.findOne(Currency, { isDefault: true });
  }

  async getByCode(code: string): Promise<Currency | null> {
    const em = this.emFactory();
    return em.findOne(Currency, { code });
  }

  /** Runs `currency.create` (issue #2474): the write and its one audit entry commit together. */
  async create(input: CurrencyCreateInput): Promise<Currency> {
    const row = await this.commandBus.run(makeCreateCurrencyCommand(input));
    await this.invalidateDictionaryCache?.();
    return row;
  }

  /**
   * Legacy upsert kept for `/api/v1/admin/currencies/:code` backward compat.
   * The dictionary admin surface uses `update()` for the extended fields.
   * Runs `currency.upsert` (issue #2474).
   */
  async upsert(input: CurrencyUpsertInput): Promise<Currency> {
    const row = await this.commandBus.run(makeUpsertCurrencyCommand(input));
    await this.invalidateDictionaryCache?.();
    return row;
  }

  /**
   * Extended update used by the Dictionary admin surface (feature 017).
   * Supports every column on the Currency entity and enforces the spec
   * invariants. Runs `currency.update` (issue #2474).
   */
  async update(code: string, input: CurrencyUpdateInput): Promise<Currency> {
    const row = await this.commandBus.run(makeUpdateCurrencyCommand(code, input));
    await this.invalidateDictionaryCache?.();
    return row;
  }

  /**
   * Runs `currency.set_default` (issue #2474): one entry, about the promoted
   * currency; the previous default is demoted on the same transaction.
   */
  async setDefault(code: string): Promise<Currency> {
    const { value, changed } = await this.commandBus.run(makeSetDefaultCurrencyCommand(code));
    if (changed) await this.invalidateDictionaryCache?.();
    return value;
  }

  /**
   * Every consumer reference to `code`, across the platform (feature 077, D-87).
   *
   * This used to be five hand-written `count(*)` statements naming
   * `sales_channels`, `promotions`, `price_lists` and `countries` — four tables
   * this module does not own, in strings no import-level boundary check can
   * see. Three of them are contributed descriptors now
   * (`currencyReferenceRegistry`); the fourth is the kernel's channel table,
   * which this module may read through the ORM because the kernel is not a
   * module (D-32).
   *
   * Channels are counted in memory rather than in SQL: a deployment has tens of
   * them, both questions are about the same rows, and `currencies` is a JSON
   * array whose containment test was the reason the statement existed at all.
   */
  async countDependents(code: string): Promise<DictionaryReference[]> {
    const channels = await this.emFactory().find(SalesChannel, {});
    const references: DictionaryReference[] = [];

    const asDefault = channels.filter((channel) => channel.defaultCurrency === code).length;
    if (asDefault > 0) {
      references.push({
        ownerModuleId: 'sales_channels',
        consumer: 'sales_channels',
        tableName: 'sales_channels',
        columnName: 'default_currency',
        code,
        count: asDefault,
        blocking: true,
      });
    }

    const listed = channels.filter((channel) => channel.currencies.includes(code)).length;
    if (listed > 0) {
      references.push({
        ownerModuleId: 'sales_channels',
        consumer: 'sales_channels',
        tableName: 'sales_channels',
        columnName: 'currencies[]',
        code,
        count: listed,
        blocking: true,
      });
    }

    const registry = this.referenceRegistry?.();
    if (registry) references.push(...(await registry.countReferences(code)));
    return references;
  }

  /** Runs `currency.delete` (issue #2474). An unknown code writes and records nothing. */
  async remove(code: string): Promise<void> {
    const { changed } = await this.commandBus.run(
      makeDeleteCurrencyCommand({ countDependents: (c) => this.countDependents(c) }, code),
    );
    if (changed) await this.invalidateDictionaryCache?.();
  }
}
