/**
 * Issue #3742 (part 2) — the *New quote* page asks for many lines' prices in one
 * `POST /api/v1/admin/price-books/resolve`, and matches each answer to its line by key. The
 * `RfqCreatePage.*` fakes answer that call through this: one answer per line asked, under the
 * line's own key, so a fake can never hand one line another's price.
 */

export const PRICE_RESOLVE_PATH = '/api/v1/admin/price-books/resolve';

export interface ResolveLine {
  key: string;
  productId: string;
  quantity: number;
}

export interface ResolveBody {
  salesChannelId?: string;
  buyer: { organizationId?: string; customerAccountId?: string };
  lines: ResolveLine[];
}

/** Every line of `body` answered with `priceOf` (`null` = no price), keyed by the line. */
export function answerEveryLine(
  body: ResolveBody,
  priceOf: (line: ResolveLine, body: ResolveBody) => string | null,
  currency = 'PLN',
  source = 'base',
): { data: Array<{ key: string; price: { amount: string; currency: string; source: string } | null }> } {
  return {
    data: body.lines.map((line) => {
      const amount = priceOf(line, body);
      return { key: line.key, price: amount === null ? null : { amount, currency, source } };
    }),
  };
}

/** The lines every price call so far asked about, flattened in the order asked. */
export function resolvedLines(calls: ReadonlyArray<ReadonlyArray<unknown>>): Array<ResolveLine & { buyer: ResolveBody['buyer'] }> {
  return calls
    .filter(([path]) => path === PRICE_RESOLVE_PATH)
    .flatMap(([, body]) => {
      const request = body as ResolveBody;
      return request.lines.map((line) => ({ ...line, buyer: request.buyer }));
    });
}
