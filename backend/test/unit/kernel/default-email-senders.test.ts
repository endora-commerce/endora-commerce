import { asValue } from 'awilix';
import { describe, expect, it } from 'vitest';
import type { TransactionalEmailSender } from '@endora-commerce/contracts';
import {
  createModuleContext,
  createModuleRegistrationSink,
  createRootContainer,
  ErasureGrantRegistry,
} from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import type { ModuleContext } from '../../../src/kernel/index.js';
import { registerModule as registerPayments } from '../../../../packages/modules/payments/src/backend/index.js';
import { registerModule as registerShipments } from '../../../../packages/modules/shipments/src/backend/index.js';

/**
 * Issue #3109 — `payments` and `shipments` send through `transactional_emails` with nothing contributed.
 *
 * `compose-app-contributions.test.ts` counts that the reference deployment no longer hands them a sender;
 * this says what they use instead. The e-mails themselves are covered on a composed instance in
 * `test/integration/kernel/instance-payment-shipment-emails.test.ts`, which a pull request does not run.
 */
const senderNamed = (name: string): TransactionalEmailSender =>
  ({ name, send: async () => ({ status: 'sent' }) }) as unknown as TransactionalEmailSender;

function compose(id: string, registerModule: (ctx: ModuleContext) => void) {
  const container = createRootContainer();
  registerModule(
    createModuleContext({
      module: { id, version: '1.0.0' },
      container,
      eventBus: new EventBus(),
      sink: createModuleRegistrationSink(),
      erasureGrantRegistry: new ErasureGrantRegistry(),
      log: { info: () => {}, warn: () => {}, error: () => {} },
    }),
  );
  return container;
}

describe.each([
  ['payments', 'paymentEmailSender', registerPayments],
  ['shipments', 'shipmentEmailSender', registerShipments],
] as const)('the e-mail sender of %s', (id, name, registerModule) => {
  it('is the one transactional_emails exposes, read at every e-mail', () => {
    const container = compose(id, registerModule);
    let exposed: TransactionalEmailSender | undefined;
    container.register({ transactionalEmailSenderAccessor: asValue(() => exposed) });
    const sender = container.resolve<() => TransactionalEmailSender | undefined>(name);

    expect(sender()).toBeUndefined();
    exposed = senderNamed('platform');
    expect(sender()).toBe(exposed);
  });

  it('is the one a composition contributes, when it does', () => {
    const container = compose(id, registerModule);
    const own = senderNamed('own');
    container.register({
      transactionalEmailSenderAccessor: asValue(() => senderNamed('platform')),
      [name]: asValue(() => own),
    });

    expect(container.resolve<() => TransactionalEmailSender | undefined>(name)()).toBe(own);
  });
});
