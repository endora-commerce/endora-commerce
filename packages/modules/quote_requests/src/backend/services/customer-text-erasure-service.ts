import type { EntityManager } from '@mikro-orm/postgresql';
import type { CustomerAccountReadPort } from '@endora-commerce/contracts';
import type { CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import type { AuditRedactionPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { CUSTOMER_TEXT_ERASURE_RULES_VERSION, makeEraseCustomerTextsCommand } from '../commands/erase-customer-texts.command.js';
import { QUOTE_REQUEST_AUDIT_REDACTION_KEEP_KEYS } from './quote-request-audit-state.js';

/** Requests an account's erasure takes per transaction, before their families are added. */
export const CUSTOMER_TEXT_ERASURE_BATCH = 50;
const FIRST_ID = '00000000-0000-0000-0000-000000000000';

export const CUSTOMER_TEXT_ERASURE_REASON = 'quote_requests: erase the texts of an anonymised customer account';

export interface CustomerTextErasureServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly auditRedaction: Pick<AuditRedactionPort, 'redact'>;
  /** The grant `ctx.erasureGrant` gave this module for the Command. */
  readonly erasure: ErasureGrant;
}

/** Every account with something on a quote request: the contact, whoever recorded a revision, whoever acted. */
const ACCOUNTS = `
  select "customer_account_id" as "id" from "quote_requests"
  union select "created_by_customer_account_id" from "quote_request_revisions" where "created_by_customer_account_id" is not null
  union select "actor_customer_account_id" from "quote_request_events" where "actor_customer_account_id" is not null`;

const NOT_DONE = `not exists (
  select 1 from "quote_request_customer_erasures" d where d."customer_account_id" = a."id" and d."rules_version" >= ?)`;

/**
 * Removes an anonymised customer's own texts from the quote requests (issue #3914;
 * `commands/erase-customer-texts.command.ts` states what goes). Two triggers, as in `forms` and
 * `returns`:
 *
 * - `customer_account.anonymized.v1` ({@link eraseForAccount});
 * - the daily pass (`ctx.erasurePass`, issue #3915), which the platform runs while the module is
 *   off. It finds the accounts anonymised before this existed or under older rules, and those a
 *   failed run left. An account done is recorded and not visited again.
 */
export class CustomerTextErasureService {
  constructor(private readonly deps: CustomerTextErasureServiceDeps) {}

  /** The subscriber's body, in the system scope: there is no request behind it. */
  eraseForAccount(customerAccountId: string): Promise<void> {
    return withSystemScope(CUSTOMER_TEXT_ERASURE_REASON, () => this.#erase(customerAccountId));
  }

  /** Whether any account is left to ask about — one boolean, asked outside any scope. */
  async hasWork(): Promise<boolean> {
    const [row] = await this.#query<{ any: boolean }>(
      `select exists (select 1 from (${ACCOUNTS}) a where ${NOT_DONE}) as "any"`,
      [CUSTOMER_TEXT_ERASURE_RULES_VERSION],
    );
    return row?.any === true;
  }

  /** The next page of the accounts not done under the current rules; which are anonymised is the platform's to say. */
  async accounts({ after, limit }: { readonly after: string | null; readonly limit: number }): Promise<readonly string[]> {
    const rows = await this.#query<{ id: string }>(
      `select a."id" from (${ACCOUNTS}) a where a."id" > ? and ${NOT_DONE} order by a."id" limit ${limit}`,
      [after ?? FIRST_ID, CUSTOMER_TEXT_ERASURE_RULES_VERSION],
    );
    return rows.map((row) => row.id);
  }

  /** The pass's erasure of one account, inside its scope. */
  async erase(customerAccountId: string, accounts: Pick<CustomerAccountReadPort, 'findById'>): Promise<void> {
    // The record of an account done refers to the account, so one that has none is looked at again.
    await this.#erase(customerAccountId, (await accounts.findById(customerAccountId)) !== null);
  }

  async #erase(customerAccountId: string, hasRecord = true): Promise<void> {
    let after = FIRST_ID;
    for (;;) {
      const page = await this.#quotesOf(customerAccountId, after);
      const complete = page.length < CUSTOMER_TEXT_ERASURE_BATCH;
      const quoteRequestIds = await this.#familiesOf(page);
      // The audit history first (issue #844's rule), so a run that stops in between does both again.
      // Entries say names and counts today; one written by an earlier release may quote a text.
      if (quoteRequestIds.length > 0) {
        await this.deps.auditRedaction.redact({
          reason: 'anonymization',
          subject: { objectType: 'customer_account', objectId: customerAccountId },
          targets: [
            { objectType: 'quote_request', objectIds: quoteRequestIds, keepKeys: QUOTE_REQUEST_AUDIT_REDACTION_KEEP_KEYS },
          ],
        });
      }
      await this.deps.commandBus.run(
        makeEraseCustomerTextsCommand({ customerAccountId, quoteRequestIds, complete: complete && hasRecord, now: new Date(), erasure: this.deps.erasure }),
      );
      if (complete) return;
      after = page[page.length - 1]!;
    }
  }

  /** The requests the account is the contact of, recorded a revision of, or acted on; in id order after `after`. */
  async #quotesOf(customerAccountId: string, after: string): Promise<string[]> {
    const rows = await this.#query<{ id: string }>(
      `select q."id" from (
         select "id" from "quote_requests" where "customer_account_id" = ?
         union select "quote_request_id" from "quote_request_revisions" where "created_by_customer_account_id" = ?
         union select "quote_request_id" from "quote_request_events" where "actor_customer_account_id" = ?
       ) q where q."id" > ? order by q."id" limit ${CUSTOMER_TEXT_ERASURE_BATCH}`,
      [customerAccountId, customerAccountId, customerAccountId, after],
    );
    return rows.map((row) => row.id);
  }

  /** `ids` and every request linked to one of them by its source, in either direction and at any distance. */
  async #familiesOf(ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.#query<{ id: string }>(
      `with recursive "family" ("id", "source") as (
         select "id", "base_quote_request_id" from "quote_requests" where "id" in (${ids.map(() => '?').join(', ')})
         union
         select q."id", q."base_quote_request_id" from "quote_requests" q
           join "family" f on q."id" = f."source" or q."base_quote_request_id" = f."id"
       ) select "id" from "family" order by "id"`,
      ids,
    );
    return rows.map((row) => row.id);
  }

  #query<T extends object>(sql: string, params: readonly unknown[]): Promise<T[]> {
    return this.deps.emFactory().getConnection().execute<T[]>(sql, [...params]);
  }
}
