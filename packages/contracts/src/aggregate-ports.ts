import { z } from 'zod';

/**
 * `specs/186-aggregate-ports/` (D-293, `data-model.md` § *AggregateCommandOptions*) —
 * the shared vocabulary of the aggregate write ports (`<aggregate>CommandPort`,
 * `specs/conventions/module-composition.md` item 2a).
 */

/**
 * What a server-side caller may hand any aggregate write-port method besides its
 * input — the method's last parameter.
 *
 * - `extensions` — extension input for the command-hook modules on the method's
 *   action, keyed by module id; each hook sees only its own key. A key no present
 *   hook module claims is refused `422 COMMAND_EXTENSION_UNCLAIMED` before
 *   anything is written (`specs/176-command-hooks-outbox/`).
 * - `expectedVersion` — the aggregate `version` the caller read. Honoured where
 *   the aggregate has a `version` its admin route checks: a row that has moved on
 *   is refused `409` with the code the owner's admin route answers —
 *   `VERSION_CONFLICT` unless the port's JSDoc names its own. A port whose
 *   aggregate has none says in its JSDoc that the member is ignored.
 * - `source` — a code naming the integration that called
 *   ({@link aggregateCommandSourceSchema}), recorded as the audit entry's own
 *   `callerSource`, beside the actor and not in place of a field of the
 *   record called `source` in its `stateAfter` (issue #2672; before
 *   0.116.0 it was written into `stateAfter.source`). With no administrator
 *   the actor is `system`, and this code is what tells integrations apart
 *   (D-293.6: there is no `automation` actor kind). A code outside the pattern
 *   is refused `422 VALIDATION_FAILED` before anything is written.
 */
export interface AggregateCommandOptions {
  readonly extensions?: Readonly<Record<string, unknown>>;
  readonly expectedVersion?: number;
  readonly source?: string;
}

/** Nominal brand: a caller grant is never written by hand. */
declare const BUYER_SELF_SERVICE_CALL_GRANT: unique symbol;

/**
 * A caller's proof that it may claim an owner's action as a buyer's own write
 * through the owner's port (`specs/189-command-middleware/` D-296.15, issue
 * #2207) — the `buyerSelfService` option of a port that offers one, such as
 * `CustomerAccountCommandPort.createStandalone`.
 *
 * The kernel mints one, frozen, per action a module's manifest lists in
 * `buyerSelfServiceCalls`, and hands it to that module only, from
 * `ctx.buyerSelfServiceCallGrant(action)` while it registers. The owner's port
 * accepts it only when it is **the very object** the composition minted for
 * the port's action — identity, never shape — and refuses anything else, a
 * bare `true` included, `500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND` before it
 * builds the Command. It is not the owner's `BuyerSelfServiceGrant`, and the
 * Command Bus never accepts it as `Command.buyerSelfService`.
 *
 * Type-only: `@endora-commerce/contracts` declares the shape a port's
 * signature names; the platform mints the values.
 */
export interface BuyerSelfServiceCallGrant {
  /** The owner's action the grant claims, e.g. `customer_account.register_standalone`. */
  readonly action: string;
  /** The calling module the grant was minted for. */
  readonly moduleId: string;
  readonly [BUYER_SELF_SERVICE_CALL_GRANT]: true;
}

/**
 * The shape of {@link AggregateCommandOptions.source}: a lower-case code of at
 * most 64 characters — an id, never free text (`specs/conventions/audit-state.md`
 * list 1).
 */
export const aggregateCommandSourceSchema = z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/);

/**
 * The caller's read-modify-write over an aggregate's custom-field bag, run by
 * the owner between its own load and its own write, inside one Command. The
 * owner does not validate: the caller calls
 * `CustomFieldValuePort.validateAndMerge` inside it, and a refusal it throws
 * propagates unchanged and writes nothing.
 */
export type CustomFieldMerge = (current: Record<string, unknown>) => Promise<Record<string, unknown>>;
