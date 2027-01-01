// LanguageCountryService — feature 017 / T028.
//
// Manages the M2M between Languages and Countries plus the at-most-one-
// primary-language-per-Country invariant. The invariant is hard-enforced
// at the database via a partial unique index
// `uniq_language_countries_primary_per_country` (see migration
// `038_dictionary_init.ts`); the upsert Command implements the transactional
// promote+demote pattern so set-primary operations never violate the
// index mid-flight.
//
// Every write runs as a Command (issue #2474,
// `../commands/language-country.commands.ts`); the Command Bus records the
// write's one audit entry. The dictionary cache is told after the commit.

import type { EntityManager } from '@mikro-orm/postgresql';
import type { LanguageReadPort } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { LanguageCountry } from '../entities/language-country.entity.js';
import {
  makeRemoveLanguageCountryCommand,
  makeUpsertLanguageCountryCommand,
  type UpsertLanguageCountryInput,
} from '../commands/language-country.commands.js';

export class LanguageCountryService {
  /**
   * Feature 075, Phase C — the link row is this module's, the country is this
   * module's, the language is `languages`'. Only the last one crosses a
   * boundary and it does so through the published read port.
   */
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Issue #2474 — runs the `language_country.*` Commands, which record each write's audit entry. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    private readonly languages: LanguageReadPort,
    private readonly invalidateDictionaryCache?: () => Promise<void>,
  ) {}

  /**
   * Every link, in one statement — for a caller that is about to list every
   * language. The admin list used to ask {@link listForLanguage} once per row,
   * which was two statements while the dictionary held two languages and is
   * one per ISO 639-1 code now that it holds the catalogue.
   */
  async listAll(): Promise<LanguageCountry[]> {
    const em = this.emFactory();
    return em.find(LanguageCountry, {}, { orderBy: { languageCode: 'asc', countryCode: 'asc' } });
  }

  async listForLanguage(languageCode: string): Promise<LanguageCountry[]> {
    const em = this.emFactory();
    return em.find(LanguageCountry, { languageCode });
  }

  async listForCountry(countryCode: string): Promise<LanguageCountry[]> {
    const em = this.emFactory();
    return em.find(LanguageCountry, { countryCode });
  }

  /**
   * Runs `language_country.upsert`. A primary link demotes the country's
   * previous primary link on the same transaction; the entry is about the
   * link written only.
   */
  async upsert(input: UpsertLanguageCountryInput): Promise<LanguageCountry> {
    const row = await this.commandBus.run(
      makeUpsertLanguageCountryCommand(
        { languageExists: async (code) => (await this.languages.findByCode(code)) !== null },
        input,
      ),
    );
    await this.invalidateDictionaryCache?.();
    return row;
  }

  /** Runs `language_country.delete`. A link that does not exist writes and records nothing. */
  async remove(languageCode: string, countryCode: string): Promise<void> {
    const removed = await this.commandBus.run(makeRemoveLanguageCountryCommand(languageCode, countryCode));
    if (removed) await this.invalidateDictionaryCache?.();
  }
}
