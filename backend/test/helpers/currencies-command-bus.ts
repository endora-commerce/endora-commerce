import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { AuditLogService } from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { transactionBoundCommandBus } from './sales-channels-service.js';

/**
 * The Command Bus a suite hands a hand-built `CurrencyService`: its writes are
 * the `currency.*` Commands since issue #2474.
 *
 * Each run is opened in a system scope, because these suites call the service
 * directly, with no request around them. The bus still resolves the actor,
 * records the one entry and commits the write itself.
 */
export function currenciesTestCommandBus(bus: Pick<CommandBus, 'run'>): Pick<CommandBus, 'run'> {
  return {
    run: (command) =>
      withSystemScope('currencies test: a currency written through CurrencyService', () => bus.run(command)),
  };
}

/** {@link currenciesTestCommandBus} over the real bus, its transaction a savepoint inside the test's own. */
export function currenciesTransactionBoundCommandBus(em: () => EntityManager): Pick<CommandBus, 'run'> {
  return currenciesTestCommandBus(transactionBoundCommandBus(em, new AuditLogService(em), new EventBus()));
}
