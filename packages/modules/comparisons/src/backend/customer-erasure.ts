import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import {
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  type CustomerAccountAnonymizedEventV1,
  type CustomerAccountReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { effectiveState, lazyPort, type ModuleContext } from '@endora-commerce/platform/kernel';
import { COMPARISONS_ERASE_FOR_ACCOUNT_ACTION } from './commands/customer-erasure.command.js';
import { ComparisonsCustomerErasureService } from './services/customer-erasure.service.js';
import { startCustomerErasure } from './workers/customer-erasure-worker.js';

export interface CustomerErasureCradle {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly comparisonsCustomerErasure: ComparisonsCustomerErasureService;
}

/**
 * Issue #3942 — what this module keeps about a customer goes when their account is anonymised: at the
 * event, and once a day for the accounts whose event nobody heard here. Both stop with the module.
 * Answers the factory of the service, which `registerModule` registers.
 */
export function registerCustomerErasure(
  ctx: ModuleContext,
): (cradle: CustomerErasureCradle) => ComparisonsCustomerErasureService {
  const erasure = ctx.erasureGrant(COMPARISONS_ERASE_FOR_ACCOUNT_ACTION);
  const cradle = (): CustomerErasureCradle => ctx.cradle<CustomerErasureCradle>();

  ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, async (payload) => {
    await cradle().comparisonsCustomerErasure.eraseForAccount((payload as CustomerAccountAnonymizedEventV1).customerAccountId);
  });

  ctx.routes(async (app) => {
    const { comparisonsCustomerErasure, processRunsWorkers, moduleQueueRedis } = cradle();
    await startCustomerErasure({
      deps: { isPresent: () => effectiveState.isPresent('comparisons'), erasure: comparisonsCustomerErasure, log: ctx.log },
      processRunsWorkers,
      moduleQueueRedis,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => app.addHook('onClose', close),
    });
  });

  return ({ emFactory, commandBus }) =>
    new ComparisonsCustomerErasureService({
      emFactory,
      commandBus,
      customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
      erasure,
      log: ctx.log,
    });
}
