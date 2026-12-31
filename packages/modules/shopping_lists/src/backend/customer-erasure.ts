import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import {
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  type CustomerAccountAnonymizedEventV1,
  type CustomerAccountReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { effectiveState, lazyPort, type ModuleContext } from '@endora-commerce/platform/kernel';
import { SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION } from './commands/customer-erasure.command.js';
import { ShoppingListsCustomerErasureService } from './services/customer-erasure.service.js';
import { startCustomerErasure } from './workers/customer-erasure-worker.js';

export interface CustomerErasureCradle {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly shoppingListsCustomerErasure: ShoppingListsCustomerErasureService;
}

/**
 * Issue #3942 — what this module keeps about a customer goes when their account is anonymised: at the
 * event, and once a day for the accounts whose event nobody heard here. Both stop with the module.
 * Answers the factory of the service, which `registerModule` registers.
 */
export function registerCustomerErasure(
  ctx: ModuleContext,
): (cradle: CustomerErasureCradle) => ShoppingListsCustomerErasureService {
  const erasure = ctx.erasureGrant(SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION);
  const cradle = (): CustomerErasureCradle => ctx.cradle<CustomerErasureCradle>();

  ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, async (payload) => {
    await cradle().shoppingListsCustomerErasure.eraseForAccount((payload as CustomerAccountAnonymizedEventV1).customerAccountId);
  });

  ctx.routes(async (app) => {
    const { shoppingListsCustomerErasure, processRunsWorkers, moduleQueueRedis } = cradle();
    await startCustomerErasure({
      deps: { isPresent: () => effectiveState.isPresent('shopping_lists'), erasure: shoppingListsCustomerErasure, log: ctx.log },
      processRunsWorkers,
      moduleQueueRedis,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => app.addHook('onClose', close),
    });
  });

  return ({ emFactory, commandBus }) =>
    new ShoppingListsCustomerErasureService({
      emFactory,
      commandBus,
      customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
      erasure,
      log: ctx.log,
    });
}
