import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import {
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  type CustomerAccountAnonymizedEventV1,
  type CustomerAccountReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { effectiveState, lazyPort, type ModuleContext } from '@endora-commerce/platform/kernel';
import { AVAILABILITY_ERASE_FOR_ACCOUNT_ACTION } from './commands/availability-request-erasure.command.js';
import { AvailabilityRequestErasureService } from './services/availability-request-erasure.service.js';
import { startCustomerErasure } from './workers/customer-erasure-worker.js';

export interface CustomerErasureCradle {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly inventoryCustomerErasure: AvailabilityRequestErasureService;
}

/**
 * Issue #3935 — what this module keeps about a customer goes when their account is anonymised: at the
 * event, and once a day for the accounts whose event nobody heard here. Both stop with the module.
 * Answers the factory of the service, which `registerModule` registers.
 */
export function registerCustomerErasure(
  ctx: ModuleContext,
): (cradle: CustomerErasureCradle) => AvailabilityRequestErasureService {
  const erasure = ctx.erasureGrant(AVAILABILITY_ERASE_FOR_ACCOUNT_ACTION);
  const cradle = (): CustomerErasureCradle => ctx.cradle<CustomerErasureCradle>();

  ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, async (payload) => {
    await cradle().inventoryCustomerErasure.eraseForAccount((payload as CustomerAccountAnonymizedEventV1).customerAccountId);
  });

  ctx.routes(async (app) => {
    const { inventoryCustomerErasure, processRunsWorkers, moduleQueueRedis } = cradle();
    await startCustomerErasure({
      deps: { isPresent: () => effectiveState.isPresent('inventory'), erasure: inventoryCustomerErasure, log: ctx.log },
      processRunsWorkers,
      moduleQueueRedis,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => app.addHook('onClose', close),
    });
  });

  return ({ emFactory, commandBus }) =>
    new AvailabilityRequestErasureService({
      emFactory,
      commandBus,
      customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
      erasure,
      log: ctx.log,
    });
}
