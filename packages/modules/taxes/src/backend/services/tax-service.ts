import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  DictionaryReferenceError,
  ERROR_CODES,
  dispatchValidatorMode,
  type DictionaryValidator,
  type ResolvedTax,
  type TaxResolutionInput,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { Tax } from '../entities/tax.entity.js';
import { makeDeleteTaxCommand, makeUpsertTaxCommand, type TaxUpsertInput } from '../commands/tax.commands.js';

/**
 * TaxService (T131 / FR-051).
 *
 * `taxRateFor({ country, productType, vatStatus })` returns the applicable
 * rate. Resolution rules:
 *   - A rule matches when each of its narrowing fields is either null
 *     (unconstrained) or equal to the corresponding input field.
 *   - Among matching rules, the one with the most narrowed fields wins.
 *   - Ties are broken by `priority` desc, then `createdAt` asc.
 *   - When no rule matches, the row with `isDefault=true` wins.
 *   - When no default exists either, the resolver returns `{ source: 'none' }` —
 *     an answer that carries no rate, because there is none to carry.
 *
 * The last line is the whole point of the union (issue #124). A configured 0%
 * rate comes back as `{ source: 'rule' | 'default', rate: 0 }` and prices an
 * order; "nothing is configured" comes back without a `rate` at all, so no
 * consumer can spend it as zero by accident. Absence of the module itself is
 * neither: the port gate refuses the resolution before it starts.
 */
export class TaxService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Issue #2474 — runs the `tax.upsert` and `tax.delete` Commands, which record each write's audit entry. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    /** Feature 005 / T027b — auto-bind newly-created Taxes to the system default. */
    private readonly salesChannelMembership?: SalesChannelMembershipPort,
    private readonly dictionaryValidator?: DictionaryValidator,
  ) {}

  async list(): Promise<Tax[]> {
    return this.emFactory().find(Tax, {}, { orderBy: { priority: 'desc', code: 'asc' } });
  }

  async getById(id: string): Promise<Tax> {
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Tax ${id} not found.`);
    const row = await this.emFactory().findOne(Tax, { id });
    if (!row) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Tax ${id} not found.`);
    return row;
  }

  /**
   * Runs `tax.upsert` (issue #2474): the write and its one audit entry commit
   * together. A rule this write created is then bound to the system-default
   * sales channel when it belongs to none, as before.
   */
  async upsertByCode(input: TaxUpsertInput): Promise<Tax> {
    const stored = await this.emFactory().findOne(Tax, { code: input.code });
    const { tax, created } = await this.commandBus.run(
      makeUpsertTaxCommand(
        {
          validateCountry: (country, existing) =>
            this.validateCountry(
              country,
              existing ? dispatchValidatorMode(existing.country, country) : 'create-or-change',
            ),
        },
        input,
        stored?.id ?? randomUUID(),
      ),
    );
    if (created && this.salesChannelMembership) {
      await this.salesChannelMembership.bindToDefaultIfEmpty('tax', tax.id);
    }
    return tax;
  }

  /** Runs `tax.delete` (issue #2474). A malformed or unknown id writes and records nothing. */
  async remove(id: string): Promise<void> {
    if (!isUuidShape(id)) return;
    await this.commandBus.run(makeDeleteTaxCommand(id));
  }

  async taxRateFor(input: TaxResolutionInput): Promise<ResolvedTax> {
    const em = this.emFactory();
    const all = await em.find(Tax, {});
    const matching = all
      .filter((t) => !t.isDefault)
      .filter((t) => {
        if (t.country != null && t.country !== input.country) return false;
        if (t.productType != null && t.productType !== input.productType) return false;
        if (
          t.appliesToVatStatuses.length > 0 &&
          !t.appliesToVatStatuses.includes(input.vatStatus)
        ) {
          return false;
        }
        return true;
      });
    if (matching.length > 0) {
      matching.sort((a, b) => {
        const specA = specificity(a);
        const specB = specificity(b);
        if (specA !== specB) return specB - specA;
        if (a.priority !== b.priority) return b.priority - a.priority;
        return a.createdAt.getTime() - b.createdAt.getTime();
      });
      const winner = matching[0]!;
      return { rate: Number(winner.rate), taxId: winner.id, source: 'rule' };
    }
    const defaultRule = all.find((t) => t.isDefault);
    if (defaultRule) {
      return { rate: Number(defaultRule.rate), taxId: defaultRule.id, source: 'default' };
    }
    return { source: 'none' };
  }

  private async validateCountry(
    country: string,
    mode: 'create-or-change' | 'unchanged',
  ): Promise<void> {
    if (!this.dictionaryValidator) return;
    try {
      await this.dictionaryValidator.validateCountryCode(country, mode);
    } catch (err) {
      if (err instanceof DictionaryReferenceError) {
        throw new HttpError(
          409,
          err.code,
          err.code === 'DICTIONARY_ENTRY_INACTIVE'
            ? `Country code ${err.entryCode} is no longer available for tax rules.`
            : `Country code ${err.entryCode} is not recognised.`,
          [{ path: 'country', issue: err.code }],
        );
      }
      throw err;
    }
  }
}

function specificity(t: Tax): number {
  let n = 0;
  if (t.country != null) n += 1;
  if (t.productType != null) n += 1;
  if (t.appliesToVatStatuses.length > 0) n += 1;
  return n;
}
