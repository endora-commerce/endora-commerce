import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { getTenantContext, withSystemScope } from '@endora-commerce/platform/tenancy';
import { transactionBoundCommandBus } from './sales-channels-service.js';

/**
 * The Command Bus a `setupTestDb` suite hands a hand-built `AddressService`:
 * its create, update and delete are Commands since issue #2474.
 *
 * It is {@link transactionBoundCommandBus} — the real bus, its transaction a
 * savepoint inside the test's own. A run inside an ambient context (a job under
 * test entering its system scope, say) keeps that context; one a suite makes
 * directly, to seed an address, is opened in a system scope, since the bus
 * refuses a Command with no context. The bus still resolves the actor and
 * records the one entry itself.
 */
export function addressesTestCommandBus(em: () => EntityManager, audit: AuditPort): Pick<CommandBus, 'run'> {
  const bus = transactionBoundCommandBus(em, audit, new EventBus());
  return {
    run: <T>(command: Command<T>): Promise<T> =>
      getTenantContext() !== undefined
        ? bus.run(command)
        : withSystemScope('addresses integration test: an address write', () => bus.run(command)),
  };
}
