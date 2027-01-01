import type { EntityManager } from '@mikro-orm/postgresql';
import type { CustomerAccountReadPort, KeptCustomerNoteReadReason, KeptDataRetentionPort } from '@endora-commerce/contracts';
import type { CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { makePutAwayCustomerNoteCommand, makeReadKeptCustomerNoteCommand } from '../commands/kept-customer-note.commands.js';
import { ORDER_STATUS_COMPLETED } from '../domain/order-status-graph.js';
import { OrderKeptCustomerNote } from '../entities/order-kept-customer-note.entity.js';
import type { Order } from '../entities/order.entity.js';
import { anyRowExists, type ProbeExecutor } from './scheduled-work-probe.js';

/** Accounts asked about at once. */
const ACCOUNT_PAGE = 500;

/** A completed order that still carries a customer's note; the partial index holds its first two conditions. */
const WITH_NOTE = `from "orders" where "customer_note" is not null and "customer_note_source" = 'customer' and "status" = ?`;

export interface KeptCustomerNoteServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: () => Pick<CommandBus, 'run'>;
  readonly accounts: Pick<CustomerAccountReadPort, 'findByIds'>;
  readonly retention: KeptDataRetentionPort;
  readonly erasure: ErasureGrant;
}

/**
 * The notes customers typed at checkout, once the account is anonymized (issue #3938): out of the order, kept
 * for the shop's period, and read only on the record. An order of an account that is live, or deleted and
 * still restorable, keeps its note; so does one that is still in progress.
 */
export class KeptCustomerNoteService {
  constructor(private readonly deps: KeptCustomerNoteServiceDeps) {}

  /** Asked outside a tenant scope: yes or no and nothing else. */
  async hasWork(): Promise<boolean> {
    return anyRowExists(this.deps.emFactory() as unknown as ProbeExecutor, [
      { from: WITH_NOTE, params: [ORDER_STATUS_COMPLETED] },
    ]);
  }

  /**
   * Puts the notes of every anonymized account away. The daily run finds what the event missed, an order
   * completed after the anonymization, and accounts anonymized before this existed. Runs in the system scope.
   */
  async sweep(now: Date = new Date()): Promise<number> {
    let done = 0;
    let after: string | null = null;
    const failures: unknown[] = [];
    for (;;) {
      const page: readonly string[] = await this.accountsWithNotes(after);
      const accounts = page.length === 0 ? [] : await this.deps.accounts.findByIds(page);
      for (const account of accounts) {
        if (account.anonymizedAt === null) continue;
        try {
          done += await this.putAway(account.id, now);
        } catch (error) {
          rethrowIfModuleDisabled(error);
          failures.push(error);
        }
      }
      if (page.length < ACCOUNT_PAGE) break;
      after = page[page.length - 1]!;
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, `The notes of ${failures.length} account(s) could not be put away; ${done} note(s) were.`);
    }
    return done;
  }

  /** The same for one account, as its anonymization is announced. An event is no proof, so the account is asked for. */
  async putAwayForAccount(customerAccountId: string, now: Date = new Date()): Promise<number> {
    const [account] = await this.deps.accounts.findByIds([customerAccountId]);
    return account === undefined || account.anonymizedAt === null ? 0 : this.putAway(account.id, now);
  }

  /** What the order screen says of a note put away. The caller has loaded the order through its scope. */
  async of(order: Pick<Order, 'id'>): Promise<{ putAwayAt: string } | null> {
    const kept = await this.deps
      .emFactory()
      .findOne(OrderKeptCustomerNote, { orderId: order.id }, { fields: ['putAwayAt'], disableIdentityMap: true });
    return kept ? { putAwayAt: kept.putAwayAt.toISOString() } : null;
  }

  /** The note, once the reading is recorded. The caller has loaded the order through its scope. */
  read(order: Pick<Order, 'id'>, reason: KeptCustomerNoteReadReason): Promise<string> {
    return this.deps.commandBus().run(makeReadKeptCustomerNoteCommand(order.id, reason));
  }

  private async accountsWithNotes(after: string | null): Promise<readonly string[]> {
    const rows = await this.deps.emFactory().execute<Array<{ id: string }>>(
      `select distinct "placed_by_customer_account_id" as "id" ${WITH_NOTE}
         ${after === null ? '' : 'and "placed_by_customer_account_id" > ?'}
        order by 1 limit ${ACCOUNT_PAGE}`,
      [ORDER_STATUS_COMPLETED, ...(after === null ? [] : [after])],
    );
    return rows.map((row) => row.id);
  }

  private async putAway(customerAccountId: string, now: Date): Promise<number> {
    const orders = await this.deps.emFactory().execute<Array<{ id: string }>>(
      `select "id" ${WITH_NOTE} and "placed_by_customer_account_id" = ? order by "id"`,
      [ORDER_STATUS_COMPLETED, customerAccountId],
    );
    if (orders.length === 0) return 0;
    // A period that cannot be read stops here, with every note where it is.
    const retentionYears = await this.deps.retention.years();
    let done = 0;
    for (const { id } of orders) {
      const command = makePutAwayCustomerNoteCommand({ orderId: id, retentionYears, now, erasure: this.deps.erasure });
      if ((await this.deps.commandBus().run(command)) !== null) done += 1;
    }
    return done;
  }
}
