import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { InvoiceDeferredIssue } from '../entities/invoice-deferred-issue.entity.js';
import {
  makeDeferInvoiceCommand,
  makeWithdrawDeferredInvoiceCommand,
  type DeferInvoiceCommandInput,
} from '../commands/invoice-deferral.commands.js';
import { anyRowExists } from './scheduled-work-probe.js';

/** How many waiting orders are read at a time. */
const BATCH = 100;

export interface DeferredInvoicesDeps {
  emFactory: () => EntityManager;
  commandBus: Pick<CommandBus, 'run'>;
}

/** The automatic invoices that wait for a return to be settled (issue #2903). */
export class DeferredInvoices {
  constructor(private readonly deps: DeferredInvoicesDeps) {}

  /** The order's waiting invoice, or `null`. */
  find(orderId: string): Promise<InvoiceDeferredIssue | null> {
    return this.deps.emFactory().findOne(InvoiceDeferredIssue, { orderId });
  }

  /** Records that the order's invoice waits; says nothing twice about the same return. */
  async defer(input: DeferInvoiceCommandInput): Promise<void> {
    const waiting = await this.find(input.orderId);
    if (waiting && (waiting.returnCaseId ?? null) === input.returnCaseId) return;
    // A settlement that is running names no return, and does not replace one that is known.
    if (waiting && input.returnCaseId === null) return;
    await this.deps.commandBus.run(makeDeferInvoiceCommand(input));
  }

  /** Ends the wait of an order that will not be invoiced. */
  async withdraw(orderId: string, reason: string): Promise<void> {
    if (await this.find(orderId)) await this.deps.commandBus.run(makeWithdrawDeferredInvoiceCommand({ orderId, reason }));
  }

  /** Whether any order waits, asked by the scheduled tick outside a tenant scope. */
  async hasWaiting(): Promise<boolean> {
    return anyRowExists(this.deps.emFactory(), [{ from: `from "invoice_deferred_issues"`, params: [] }]);
  }

  /** Every waiting order, once, in batches: one that keeps waiting does not hold back the others. */
  async forEachWaiting(visit: (orderId: string) => Promise<void>): Promise<void> {
    let after: string | null = null;
    for (;;) {
      const rows: InvoiceDeferredIssue[] = await this.deps.emFactory().find(
        InvoiceDeferredIssue,
        after === null ? {} : { orderId: { $gt: after } },
        { orderBy: { orderId: 'asc' }, limit: BATCH },
      );
      for (const row of rows) await visit(row.orderId);
      if (rows.length < BATCH) return;
      after = rows[rows.length - 1]!.orderId;
    }
  }
}
