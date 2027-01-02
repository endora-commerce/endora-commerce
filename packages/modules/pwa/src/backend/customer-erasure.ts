import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import { CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, type CustomerAccountAnonymizedEventV1 } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { PWA_ERASE_FOR_ACCOUNT_ACTION } from './commands/push-customer-erasure.command.js';
import { CUSTOMER_ERASURE_SCOPE_REASON, PushCustomerErasureService } from './services/push-customer-erasure.service.js';
import { startCustomerErasure } from './workers/customer-erasure-worker.js';

export interface CustomerErasureCradle {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly pwaCustomerErasure: PushCustomerErasureService;
}

/**
 * Issue #3935 — what this module keeps about a customer goes when their account is anonymised: at the
 * event, and once a day for the accounts whose event nobody heard here. While the module is off the
 * platform runs that pass (issue #3915).
 * Answers the factory of the service, which `registerModule` registers.
 */
export function registerCustomerErasure(
  ctx: ModuleContext,
): (cradle: CustomerErasureCradle) => PushCustomerErasureService {
  const erasure = ctx.erasureGrant(PWA_ERASE_FOR_ACCOUNT_ACTION);
  const cradle = (): CustomerErasureCradle => ctx.cradle<CustomerErasureCradle>();

  const pass = ctx.erasurePass({
    id: 'customer-erasure',
    scopeReason: CUSTOMER_ERASURE_SCOPE_REASON,
    erasesAccountsWithoutRecord: true,
    hasWork: () => cradle().pwaCustomerErasure.hasWork(),
    accounts: (page) => cradle().pwaCustomerErasure.accounts(page),
    erase: (customerAccountId) => cradle().pwaCustomerErasure.erase(customerAccountId),
  });

  ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, async (payload) => {
    await cradle().pwaCustomerErasure.eraseForAccount((payload as CustomerAccountAnonymizedEventV1).customerAccountId);
  });

  ctx.routes(async (app) => {
    const { processRunsWorkers, moduleQueueRedis } = cradle();
    await startCustomerErasure({
      pass,
      processRunsWorkers,
      moduleQueueRedis,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => app.addHook('onClose', close),
    });
  });

  return ({ emFactory, commandBus }) =>
    new PushCustomerErasureService({ emFactory, commandBus, erasure });
}
