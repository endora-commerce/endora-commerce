import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { AuditLogService } from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { transactionBoundCommandBus } from './sales-channels-service.js';

/**
 * The Command Bus a suite hands a hand-built `CountryService`,
 * `LanguageCountryService` or `TranslationService`: their writes are the
 * `country.*`, `language_country.*` and `dictionary_translation.*` Commands
 * since issue #2474.
 *
 * Each run is opened in a system scope, because these suites call the service
 * directly, with no request around them. The bus still resolves the actor,
 * records the one entry and commits the write itself.
 */
export function dictionariesTestCommandBus(bus: Pick<CommandBus, 'run'>): Pick<CommandBus, 'run'> {
  return {
    run: (command) =>
      withSystemScope('dictionaries test: a dictionary entry written through its service', () => bus.run(command)),
  };
}

/** {@link dictionariesTestCommandBus} over the real bus, its transaction a savepoint inside the test's own. */
export function dictionariesTransactionBoundCommandBus(em: () => EntityManager): Pick<CommandBus, 'run'> {
  return dictionariesTestCommandBus(transactionBoundCommandBus(em, new AuditLogService(em), new EventBus()));
}
