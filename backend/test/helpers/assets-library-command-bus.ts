import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { AuditLogService } from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { transactionBoundCommandBus } from './sales-channels-service.js';

/**
 * The Command Bus a suite hands a hand-built `AssetsLibraryService`: its
 * writes are the `asset.*` Commands since issue #2474.
 *
 * Each run is opened in a system scope, because these suites call the service
 * directly, with no request around them. The bus still resolves the actor,
 * records the one entry and commits the write itself.
 */
export function assetsLibraryTestCommandBus(bus: Pick<CommandBus, 'run'>): Pick<CommandBus, 'run'> {
  return {
    run: (command) =>
      withSystemScope('assets_library test: an asset written through its service', () => bus.run(command)),
  };
}

/** {@link assetsLibraryTestCommandBus} over the real bus, its transaction a savepoint inside the test's own. */
export function assetsLibraryTransactionBoundCommandBus(em: () => EntityManager): Pick<CommandBus, 'run'> {
  return assetsLibraryTestCommandBus(transactionBoundCommandBus(em, new AuditLogService(em), new EventBus()));
}

/** Runs `fn` — an upload or another write through the composed library — in a system scope. */
export function asAssetsLibrarySystem<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScope('assets_library test: an asset written through the composed library', fn);
}
