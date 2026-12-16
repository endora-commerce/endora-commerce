import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { AuditLogService } from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { transactionBoundCommandBus } from './sales-channels-service.js';

/**
 * The Command Bus a suite hands a hand-built `TaxService`: its rule writes are
 * the `tax.upsert` and `tax.delete` Commands since issue #2474.
 *
 * Each run is opened in a system scope, because these suites call the service
 * directly, with no request around them. The bus still resolves the actor,
 * records the one entry and commits the write itself.
 */
export function taxesTestCommandBus(bus: Pick<CommandBus, 'run'>): Pick<CommandBus, 'run'> {
  return {
    run: (command) => withSystemScope('taxes test: a tax rule written through TaxService', () => bus.run(command)),
  };
}

/** {@link taxesTestCommandBus} over the real bus, its transaction a savepoint inside the test's own. */
export function taxesTransactionBoundCommandBus(em: () => EntityManager): Pick<CommandBus, 'run'> {
  return taxesTestCommandBus(transactionBoundCommandBus(em, new AuditLogService(em), new EventBus()));
}
