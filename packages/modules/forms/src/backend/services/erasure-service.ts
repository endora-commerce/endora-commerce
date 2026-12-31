import type { Command, CommandBus, CommandContext, ErasureGrant } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { FormEntry } from '../entities/form-entry.entity.js';
import { releaseCounters } from './entry-commands.js';

/**
 * FR-047 — the entries attributed to an anonymised customer account are erased, with their notes
 * (`specs/170-forms-module/` research R-17; OQ-1: at **anonymisation**, the irreversible step, so a
 * soft-deleted account restored within its window keeps its entries).
 *
 * Two triggers, one Command `forms.entries.erase_for_account` on the account:
 *
 * - **the event** — `customer_account.anonymized.v1`, heard within the sweep step that anonymised
 *   the account ({@link ErasureService.eraseForAccount}, in the system scope: the account's entries
 *   belong to its organisation, whoever runs the sweep);
 * - **the reconciliation** — the erasure pass this module registers offers the platform the
 *   accounts its entries are attributed to ({@link ErasureService.accounts}) and erases the entries
 *   of those the platform hands back as anonymised or without a record
 *   ({@link ErasureService.erase}). It is state-based, so an anonymisation that happened while
 *   this module was off — its subscriber gated — is caught by the platform's daily run of the same
 *   pass (`ctx.erasurePass`, issue #3915), or on the first tick after the return.
 *
 * Entries are matched by attribution only, never by e-mail: an anonymous entry that carries the
 * same address is not this account's to the platform (documented for the operator). Audit states
 * hold counts and form ids — never an answer or the address.
 */

type Em = CommandContext['em'];

export const ERASURE_BATCH = 500;
export const FORMS_ERASE_FOR_ACCOUNT_REASON = 'forms: erase the entries of an anonymised customer account';

/** The erasure's action, as the manifest's `erasureActions` lists it. */
export const FORMS_ERASE_FOR_ACCOUNT_ACTION = 'forms.entries.erase_for_account';

/**
 * `forms.entries.erase_for_account` — at most `limit` entries attributed to the account.
 *
 * **A declared erasure** (`specs/189-command-middleware/` D-296.13, FR-066): the manifest lists
 * it in `erasureActions`, since no field set carries it, and it carries `erasure`, the grant this
 * module received from `ctx.erasureGrant`. The bus runs it only with that grant, and only then past
 * a deployment's catch-all or prefix `admit` (D-296.11, D-296.12).
 */
export function eraseForAccountCommand(
  customerAccountId: string,
  options: { readonly limit?: number; readonly erasure: ErasureGrant },
): Command<number> {
  const limit = options.limit ?? ERASURE_BATCH;
  return {
    action: FORMS_ERASE_FOR_ACCOUNT_ACTION,
    objectType: 'customer_account',
    objectId: customerAccountId,
    erasure: options.erasure,
    run: async ({ em }) => {
      const entries = await em.find(
        FormEntry,
        { customerAccountId },
        { fields: ['id', 'formId', 'status'], orderBy: { id: 'asc' }, limit },
      );
      if (entries.length === 0) return { result: 0, skipAudit: true };
      // Notes go by the foreign key's cascade.
      await em.nativeDelete(FormEntry, { id: { $in: entries.map((entry) => entry.id) } });
      const perForm = await releaseCounters(em, entries);
      return {
        result: entries.length,
        before: null,
        after: { deleted: entries.length, formIds: [...perForm.keys()].sort() },
      };
    },
  };
}

export interface ErasureServiceDeps {
  readonly emFactory: () => Em;
  readonly commandBus: CommandBus;
  /**
   * The erasure grant of `forms.entries.erase_for_account` (`specs/189-command-middleware/`
   * D-296.13), which this module's `registerModule` received from `ctx.erasureGrant`. Both
   * triggers' Command carries it; without it the composed bus refuses it `COMMAND_ERASURE_UNBOUND`.
   */
  readonly erasure: ErasureGrant;
}

export class ErasureService {
  constructor(private readonly deps: ErasureServiceDeps) {}

  /** The subscriber's body: every entry of the account, in the system scope. Answers the count. */
  eraseForAccount(customerAccountId: string): Promise<number> {
    return withSystemScope(FORMS_ERASE_FOR_ACCOUNT_REASON, () => this.erase(customerAccountId));
  }

  /**
   * Whether the reconciliation could find anything — a global read, outside any scope. Entries
   * exist only under a form, so no form means no entry; the attributed ids themselves are tenant
   * data and are read only inside the scope.
   */
  async hasWork(): Promise<boolean> {
    const rows = (await this.deps
      .emFactory()
      .getConnection()
      .execute(`select exists (select 1 from "forms") as "any"`)) as Array<{ any: boolean }>;
    return rows[0]?.any === true;
  }

  /** Every entry of one account, in the scope the caller is in. Answers the count. */
  async erase(customerAccountId: string): Promise<number> {
    let erased = 0;
    for (;;) {
      const batch = await this.deps.commandBus.run(eraseForAccountCommand(customerAccountId, { erasure: this.deps.erasure }));
      erased += batch;
      if (batch < ERASURE_BATCH) return erased;
    }
  }

  /** The next page of the distinct accounts entries are attributed to, in id order (keyset paging). */
  async accounts({ after, limit }: { readonly after: string | null; readonly limit: number }): Promise<readonly string[]> {
    // unfiltered-query-builder: the erasure sweep goes through the accounts of every
    // Organization, to erase the entries of those that were deleted or anonymised.
    const rows = (await this.deps
      .emFactory()
      .createQueryBuilder(FormEntry, 'e')
      .select('e.customerAccountId', true)
      .where(after === null ? { customerAccountId: { $ne: null } } : { customerAccountId: { $ne: null, $gt: after } })
      .orderBy({ customerAccountId: 'asc' })
      .limit(limit)
      .execute('all')) as Array<{ customerAccountId: string }>;
    return rows.map((row) => row.customerAccountId);
  }
}
