/**
 * `specs/209-quote-led-crm/` research R-10 — CRM's own key past quote-led mode's refusals.
 *
 * A write is exempt from the refusals **only** when it carries this value: the pairing's creation
 * for a document, the order joining its quote's Opportunity, a quote trigger's or an order
 * status's move, and the reconcile of a quote's parties and owner. Actor kind is not the key — a
 * module calling `opportunityCommandPort` under `withSystemScope` is refused like an operator.
 *
 * The value is a module-private `unique symbol`:
 * - no package subpath exports this file (`./backend` exports `registerModule` and `entities`);
 * - it is accepted only as a separate trailing parameter of an internal service method — never a
 *   field of a port input, a route body or a Zod schema;
 * - it cannot be serialised (`JSON.stringify` drops a symbol) nor forged (`Symbol()` makes a new
 *   one; `Symbol.for` is not used), so no request or event can carry it.
 */
export const quoteLedSystem: unique symbol = Symbol('CRM quoteLedSystem capability');

/** The type of {@link quoteLedSystem}: only that one value inhabits it. */
export type QuoteLedSystem = typeof quoteLedSystem;

/** Whether `value` is CRM's capability — the runtime check behind every exemption. */
export function isQuoteLedSystem(value: unknown): value is QuoteLedSystem {
  return value === quoteLedSystem;
}
