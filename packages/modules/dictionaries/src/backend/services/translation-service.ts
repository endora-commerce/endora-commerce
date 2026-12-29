import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CurrencyReadPort,
  DictionaryEntryType,
  LanguageReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { Country } from '../entities/country.entity.js';
import { DictionaryTranslation } from '../entities/dictionary-translation.entity.js';
import {
  makeRemoveTranslationCommand,
  makeUpsertTranslationCommand,
  translationNotFound,
  type UpsertTranslationInput,
} from '../commands/translation.commands.js';

export type { UpsertTranslationInput } from '../commands/translation.commands.js';

/**
 * Every write runs as a Command (issue #2474, `../commands/translation.commands.ts`);
 * the Command Bus records the write's one audit entry. The dictionary cache is
 * told after the commit.
 */
export class TranslationService {
  /**
   * Feature 075, Phase C — a translation's parent may be a country (this
   * module's row), a currency or a language (not). The two that are not are
   * read through their owners' ports, so a translation cannot be attached to a
   * parent the platform is no longer serving.
   */
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Issue #2474 — runs the `dictionary_translation.*` Commands, which record each write's audit entry. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    private readonly currencies: CurrencyReadPort,
    private readonly languages: LanguageReadPort,
    private readonly invalidateDictionaryCache?: () => Promise<void>,
  ) {}

  /** Runs `dictionary_translation.upsert`. */
  async upsert(input: UpsertTranslationInput): Promise<DictionaryTranslation> {
    const row = await this.commandBus.run(
      makeUpsertTranslationCommand(
        {
          foreignParentExists: async (entryType, entryCode) =>
            (entryType === 'currency'
              ? await this.currencies.findByCode(entryCode)
              : await this.languages.findByCode(entryCode)) !== null,
          findLanguage: (code) => this.languages.findByCode(code),
        },
        input,
      ),
    );
    await this.invalidateDictionaryCache?.();
    return row;
  }

  /** Runs `dictionary_translation.delete`. */
  async remove(
    entryType: DictionaryEntryType,
    entryCode: string,
    languageCode: string,
  ): Promise<void> {
    await this.commandBus.run(makeRemoveTranslationCommand(entryType, entryCode, languageCode));
    await this.invalidateDictionaryCache?.();
  }

  async listForEntry(
    entryType: DictionaryEntryType,
    entryCode: string,
  ): Promise<DictionaryTranslation[]> {
    const em = this.emFactory();
    await this.assertParentExists(em, entryType, entryCode);
    return em.find(DictionaryTranslation, { entryType, entryCode }, { orderBy: { languageCode: 'asc' } });
  }

  /**
   * The languages each entry of a type is translated into, by entry code: what
   * a list needs to say whether an entry is complete, in one read (issue #3838).
   */
  async listLanguagesByEntry(entryType: DictionaryEntryType): Promise<Record<string, string[]>> {
    const rows = await this.emFactory().find(
      DictionaryTranslation,
      { entryType },
      { fields: ['entryCode', 'languageCode'], orderBy: { entryCode: 'asc', languageCode: 'asc' } },
    );
    const byEntry: Record<string, string[]> = {};
    for (const row of rows) (byEntry[row.entryCode] ??= []).push(row.languageCode);
    return byEntry;
  }

  private async assertParentExists(
    em: EntityManager,
    entryType: DictionaryEntryType,
    entryCode: string,
  ): Promise<void> {
    const exists =
      entryType === 'country'
        ? await em.findOne(Country, { code: entryCode })
        : entryType === 'currency'
          ? await this.currencies.findByCode(entryCode)
          : await this.languages.findByCode(entryCode);
    if (!exists) throw translationNotFound(entryType, entryCode);
  }
}
