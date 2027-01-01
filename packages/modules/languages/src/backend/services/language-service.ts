import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  DictionaryReference,
  DictionaryReferenceRegistryPort,
} from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { Language } from '../entities/language.entity.js';
import {
  makeCreateLanguageCommand,
  makeRemoveLanguageCommand,
  makeSetDefaultLanguageCommand,
  makeUpdateLanguageCommand,
  makeUpsertLanguageCommand,
  type LanguageCreateInput,
  type LanguageUpdateInput,
  type LanguageUpsertInput,
} from '../commands/language.commands.js';

/**
 * LanguageService — admin CRUD over the languages pool.
 *
 * Originally introduced by feature 004 (T238 / FR-105) for the minimal
 * languages table. Extended by feature 017 to cover the new columns
 * (`nativeLabel`, `isRtl`, `fallbackCode`) and the spec invariants:
 *
 *   - exactly one default at a time (partial unique index, transactional
 *     promote+demote).
 *   - at-least-one-active (the only active row cannot be deactivated).
 *   - default-cannot-be-deactivated.
 *   - fallback-cycle guard (the `code → fallback_code → ...` chain must
 *     terminate without revisiting any node).
 *   - FK-protected hard-delete: refused while any consumer references the
 *     language (sales channels' default_language + languages JSONB,
 *     megamenu bindings, blog post / category languages, CMS page
 *     languages).
 *
 * Every write runs as a Command (issue #2474, `../commands/language.commands.ts`),
 * which checks those invariants on its own transaction; the Command Bus records
 * the write's one audit entry. The dictionary cache is told after the commit.
 */
export class LanguageService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Issue #2474 — runs the `language.*` Commands, which record each write's audit entry. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    private readonly invalidateDictionaryCache?: () => Promise<void>,
    /**
     * Resolved per call rather than captured: the registry is a singleton this
     * module owns, but the accessor keeps the constructor honest for the tests
     * that build the service without one.
     */
    private readonly referenceRegistry?: () => DictionaryReferenceRegistryPort,
  ) {}

  async list(): Promise<Language[]> {
    const em = this.emFactory();
    return em.find(Language, {}, { orderBy: { sortOrder: 'asc', code: 'asc' } });
  }

  async listActive(): Promise<Language[]> {
    const em = this.emFactory();
    // `code` tiebreak keeps the order deterministic when several languages
    // share a sortOrder (e.g. the seed default 0) — matches list() above.
    return em.find(Language, { isActive: true }, { orderBy: { sortOrder: 'asc', code: 'asc' } });
  }

  async getDefault(): Promise<Language | null> {
    const em = this.emFactory();
    return em.findOne(Language, { isDefault: true });
  }

  async getByCode(code: string): Promise<Language | null> {
    const em = this.emFactory();
    return em.findOne(Language, { code });
  }

  /** Runs `language.create`. */
  async create(input: LanguageCreateInput): Promise<Language> {
    const row = await this.commandBus.run(makeCreateLanguageCommand(input));
    await this.invalidateDictionaryCache?.();
    return row;
  }

  /**
   * Legacy upsert kept for the existing `/api/v1/admin/languages/:code`
   * endpoint. Sets only the legacy fields. The dictionary admin surface
   * uses `update()` for the extended fields. Runs `language.upsert`.
   */
  async upsert(input: LanguageUpsertInput): Promise<Language> {
    const row = await this.commandBus.run(makeUpsertLanguageCommand(input));
    await this.invalidateDictionaryCache?.();
    return row;
  }

  /**
   * Extended update used by the Dictionary admin surface (feature 017).
   * Supports every column on the Language entity and enforces the spec
   * invariants (default-cannot-be-deactivated, at-least-one-active,
   * fallback-cycle). Runs `language.update`.
   */
  async update(code: string, input: LanguageUpdateInput): Promise<Language> {
    const row = await this.commandBus.run(makeUpdateLanguageCommand(code, input));
    await this.invalidateDictionaryCache?.();
    return row;
  }

  /**
   * Runs `language.set_default`: the previous default is demoted and `code`
   * promoted on one transaction, with one entry about `code`. A language that
   * already is the default is returned as it is, and nothing is recorded.
   */
  async setDefault(code: string): Promise<Language> {
    const { language, changed } = await this.commandBus.run(makeSetDefaultLanguageCommand(code));
    if (changed) await this.invalidateDictionaryCache?.();
    return language;
  }

  /**
   * Every consumer reference to `code`, across the platform (feature 077, D-87).
   *
   * This used to be six hand-written `count(*)` statements naming
   * `sales_channels`, `megamenu_bindings`, `blog_post_languages`,
   * `blog_category_languages` and `cms_pages` — five tables this module does not
   * own, in strings no import-level boundary check can see. Four of them are
   * contributed descriptors now (`languageReferenceRegistry`); the fifth is the
   * kernel's channel table, which this module may read through the ORM because
   * the kernel is not a module (D-32).
   *
   * Channels are counted in memory rather than in SQL: a deployment has tens of
   * them, both questions are about the same rows, and `languages` is a JSON
   * array whose containment test was the reason the statement existed at all.
   */
  async countDependents(code: string): Promise<DictionaryReference[]> {
    const channels = await this.emFactory().find(SalesChannel, {});
    const references: DictionaryReference[] = [];

    const asDefault = channels.filter((channel) => channel.defaultLanguage === code).length;
    if (asDefault > 0) {
      references.push({
        ownerModuleId: 'sales_channels',
        consumer: 'sales_channels',
        tableName: 'sales_channels',
        columnName: 'default_language',
        code,
        count: asDefault,
        blocking: true,
      });
    }

    const listed = channels.filter((channel) => channel.languages.includes(code)).length;
    if (listed > 0) {
      references.push({
        ownerModuleId: 'sales_channels',
        consumer: 'sales_channels',
        tableName: 'sales_channels',
        columnName: 'languages[]',
        code,
        count: listed,
        blocking: true,
      });
    }

    const registry = this.referenceRegistry?.();
    if (registry) references.push(...(await registry.countReferences(code)));
    return references;
  }

  /** Runs `language.delete`. A code that does not exist writes and records nothing. */
  async remove(code: string): Promise<void> {
    const removed = await this.commandBus.run(
      makeRemoveLanguageCommand({ countDependents: (c) => this.countDependents(c) }, code),
    );
    if (removed) await this.invalidateDictionaryCache?.();
  }
}
