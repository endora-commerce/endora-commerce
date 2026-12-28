import {
  createDegradingAdminProductVisibility,
  lineCheckScope,
  type AdminLineCheckOperator,
  type AdminProductVisibilityPort,
} from '@endora-commerce/contracts';

/** One quote line as the refusal names it: `path` is `items.<i>`, the line's index in the body. */
export interface QuoteLineRef {
  readonly productId: string;
  readonly variantId: string | null;
  readonly path: string;
}

/**
 * Spec 202 Phase 9a (T084, research R-23 decision 2; FR-041, FR-042) — what `quote_requests`
 * asks of `product_visibility_rules`: whether the operator may put these lines on a quote. The
 * shared `degrades-without` shell (`createDegradingAdminProductVisibility`, contracts) decides the
 * owner's absence in front of the port — absent, every scope is the system's and nothing is
 * refused — and a call made while it is present is not caught (TM-3 (4)).
 */
export interface QuoteLineVisibility {
  /**
   * Resolves when the operator may quote every line; otherwise throws `422
   * PRODUCT_NOT_IN_VISIBILITY_CATEGORY` with `details = [{ path }]` (raised by the port, TM-15).
   * `{ kind: 'system' }` — a worker or an integration on `quoteRequestCommandPort` — is the named
   * system scope and refuses nothing; it is never inferred from a missing administrator id
   * (security review 3a). A `QuoteRequestOperator` is such an operator as it is.
   */
  assertLinesInCategory(operator: AdminLineCheckOperator, lines: readonly QuoteLineRef[]): Promise<void>;
  /**
   * Spec 202 T085b (FR-043, M7, OQ-12; research R-23 decision 4) — for an admin answer of the full
   * quote: per line, in order, whether it carries the "no fixed price" marker for this operator,
   * read live (`checkLines`) on the line's own variant. The module absent, the system scope or an
   * unrestricted operator mark nothing and ask the port nothing; a failure while present is not
   * caught (TM-3 (4)).
   */
  noFixedPriceLines(
    operator: AdminLineCheckOperator,
    lines: ReadonlyArray<{ readonly productId: string; readonly variantId: string | null }>,
  ): Promise<ReadonlyArray<boolean>>;
  /**
   * `specs/208-quote-line-editing/` (R-7 *Visibility*; FR-007, FR-009, FR-010; Q-13, S2) — for the
   * line catalogue: per line, in order, whether the operator may see it. The live `checkLines` on
   * the line's own variant — the primitive the write side's refusal
   * (`assertLinesInCategory`) is built on — so a line answered `false` here is exactly a line a
   * create refuses with `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`. Ids reach the port in lower case.
   * The module absent or an unrestricted operator: every line is visible and the port is not
   * asked. An `admin` operator with no id throws; a failure while present is not caught (TM-3 (4)).
   *
   * `specs/219-quote-base-document/` (FR-010, research R-08) — the same answer tells whether the
   * operator may put a carried line on a quote: its product or variant inside their visibility
   * category. The system scope answers every line.
   */
  visibleLines(
    operator: AdminLineCheckOperator,
    lines: ReadonlyArray<{ readonly productId: string; readonly variantId: string | null }>,
  ): Promise<ReadonlyArray<boolean>>;
}

export function createQuoteLineVisibility(deps: {
  isPresent: () => boolean;
  port: () => AdminProductVisibilityPort;
}): QuoteLineVisibility {
  const base = createDegradingAdminProductVisibility(deps);
  return {
    async assertLinesInCategory(operator, lines) {
      if (lines.length === 0) return;
      const scope = await lineCheckScope(base, operator);
      await base.assertLinesInCategory(scope, lines);
    },
    async noFixedPriceLines(operator, lines) {
      if (lines.length === 0) return [];
      const scope = await lineCheckScope(base, operator);
      return (await base.checkLines(scope, lines)).map((answer) => answer.noFixedPrice);
    },
    async visibleLines(operator, lines) {
      if (lines.length === 0) return [];
      const scope = await lineCheckScope(base, operator);
      const lowered = lines.map((line) => ({
        productId: line.productId.toLowerCase(),
        variantId: line.variantId ? line.variantId.toLowerCase() : null,
      }));
      return (await base.checkLines(scope, lowered)).map((answer) => answer.visible);
    },
  };
}
