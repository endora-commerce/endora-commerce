import type { CommandBus } from '@endora-commerce/platform/commands';
import { getTenantContext, withSystemScope } from '@endora-commerce/platform/tenancy';
import type { BackendServerHandle } from './test-server.js';

/**
 * The Command Bus a suite hands a hand-built `CorrectiveInvoiceProvider` or
 * `InvoiceService`: issuing an invoice and issuing a correction are the
 * `invoice.issued` and `invoice.corrected` Commands since issue #2474.
 *
 * `CommandBus.run` refuses without an ambient TenantContext (Principle XI).
 * Production has one on every path that issues a document — the admin routes,
 * a return settlement, the auto-issue subscriber under the context of the
 * status change — but these suites call the services from a bare test body.
 * Such a call runs as the system, under a named reason, while a call that
 * already has a context keeps its own actor. The bus still records the one
 * entry and commits the document itself.
 */
export function invoicesTestCommandBus(h: Pick<BackendServerHandle, 'container'>): Pick<CommandBus, 'run'> {
  const bus = h.container.resolve<CommandBus>('commandBus');
  return {
    run: (command) =>
      getTenantContext()
        ? bus.run(command)
        : withSystemScope('test: an invoices suite issuing a document directly', () => bus.run(command)),
  };
}
