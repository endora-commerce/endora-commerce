import { ERROR_CODES, type BuyerSelfServiceCallGrant } from '@endora-commerce/contracts';
import { HttpError } from '../http/error-envelope.js';
import { DuplicateBuyerSelfServiceActionError } from './hooks/errors.js';
import { KernelGrantRegistry, byCodePoint, kernelGrantOwners, mintKernelGrant, type KernelGrantDeclaration } from './kernel-grant.js';

/**
 * Buyer-self-service **call** grants (`specs/189-command-middleware/`
 * D-296.15, FR-067, research R-26, issue #2207).
 *
 * D-296.14 bound a Command's buyer-self-service claim to the grant the kernel
 * mints for the module that runs the action. It left one path open: an owner's
 * port that offers a `buyerSelfService` option — `customerAccountCommandPort`'s
 * `createStandalone` and `create` — trusted the caller's boolean and attached
 * its own grant, so any installed module that could resolve the port could
 * have field rules skipped on the owner's write. Now the caller proves it:
 *
 * - A caller lists the owner actions it may claim in its manifest's
 *   `buyerSelfServiceCalls`. The composer seals this registry, before the first
 *   module registers and in the same step as the owner grants, from
 *   `buyerSelfServiceCallsFrom(manifests)`, and refuses a call no composed
 *   manifest declares in `buyerSelfServiceActions` (`undeclared`), a call on
 *   the caller's own action (`own`) and a call whose owner is not one of the
 *   caller's edges (`no-edge`). A module that is not composed contributes
 *   nothing.
 * - The caller asks for its grant with `ctx.buyerSelfServiceCallGrant(action)`
 *   — judged at the call; a call it did not list is `unlisted` — and passes it
 *   as the port's `options.buyerSelfService`. The grant never enters the
 *   container.
 * - The owner opts in by asking `ctx.buyerSelfServiceCallCheck(action)` for one
 *   of its own actions (`not-owner` otherwise) and calling the check on the
 *   option before it builds the Command. The check binds by identity: a bare
 *   `true`, a copy, the owner's own grant, an erasure grant, another action's
 *   grant and another composition's grant are refused
 *   `500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND`, and nothing is written.
 *   There is no owner-side list: using the check is the opt-in.
 *
 * The grant is a type of its own (`BuyerSelfServiceCallGrant`, declared in
 * `@endora-commerce/contracts`, which the port signatures name and which cannot
 * depend on the platform). The Command Bus never accepts it as
 * `Command.buyerSelfService`: the bus binds that against the owner grants'
 * registry, which never minted it.
 */

/**
 * One entry of a caller's `buyerSelfServiceCalls`, with the modules the
 * caller's manifest names as edges — its `dependencies`, its
 * `acknowledgedDependencies` and its `refuses-without` edges.
 */
export interface BuyerSelfServiceCallDeclaration {
  /** The calling module. */
  readonly moduleId: string;
  /** The owner's action it claims. */
  readonly action: string;
  /** The modules the caller declares an edge to; the action's owner must be one. */
  readonly edges: readonly string[];
}

/** What the composer seals the registry from. */
export interface BuyerSelfServiceCallSealInput {
  /** Every composed caller's `buyerSelfServiceCalls` (`buyerSelfServiceCallsFrom`). */
  readonly calls: readonly BuyerSelfServiceCallDeclaration[];
  /** Every composed owner's `buyerSelfServiceActions` (`buyerSelfServiceActionsFrom`). */
  readonly owners: readonly KernelGrantDeclaration[];
}

/** Why a call grant, or an owner's check, was refused at composition. */
export type BuyerSelfServiceCallGrantRefusalReason = 'undeclared' | 'own' | 'no-edge' | 'unlisted' | 'not-owner';

/**
 * A module declared, or asked for, a buyer-self-service call it may not make,
 * or asked for the check of an action it does not own (D-296.15). Thrown during
 * composition, before the boot phase.
 */
export class BuyerSelfServiceCallGrantCompositionError extends Error {
  constructor(
    readonly moduleId: string,
    readonly action: string,
    readonly reason: BuyerSelfServiceCallGrantRefusalReason,
    readonly owner: string | null,
  ) {
    const why = {
      undeclared:
        `module '${moduleId}' lists '${action}' in buyerSelfServiceCalls, which is not listed in any composed manifest's ` +
        'buyerSelfServiceActions. Check the action for a typo, or whether its owner offers it as a buyer-self-service write.',
      own:
        `module '${moduleId}' lists '${action}' in buyerSelfServiceCalls, which is its own action. A module claims its own ` +
        `action with ctx.buyerSelfServiceGrant('${action}'); drop it from buyerSelfServiceCalls.`,
      'no-edge':
        `module '${moduleId}' lists '${action}' in buyerSelfServiceCalls, and its owner '${owner}' is not one of its dependencies, ` +
        'acknowledgedDependencies or refuses-without edges. Declare the edge the port call already needs.',
      unlisted:
        `module '${moduleId}' asked for the buyer-self-service call grant of '${action}', which its manifest does not list in ` +
        'buyerSelfServiceCalls. List it there.',
      'not-owner':
        owner === null
          ? `module '${moduleId}' asked for the buyer-self-service call check of '${action}', which is not listed in any ` +
            "composed manifest's buyerSelfServiceActions."
          : `module '${moduleId}' asked for the buyer-self-service call check of '${action}', which is declared by '${owner}'. ` +
            'Only the owner of an action checks the calls that claim it.',
    }[reason];
    super(`[buyer-self-service-call-grant] ${why}`);
    this.name = 'BuyerSelfServiceCallGrantCompositionError';
  }
}

/**
 * An owner port's refusal of a `buyerSelfService` option it cannot bind (500:
 * a defect in the calling module, not a client error). `claim` is only read
 * to word the message.
 */
export function buyerSelfServiceCallUnbound(action: string, claim: unknown): HttpError {
  return new HttpError(
    500,
    ERROR_CODES.COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND,
    claim === true
      ? `A call claiming '${action}' as a buyer's own write passed buyerSelfService: true, which is no longer accepted. ` +
          `The calling module lists the action in buyerSelfServiceCalls and passes the grant ctx.buyerSelfServiceCallGrant('${action}') returned.`
      : `A call claiming '${action}' as a buyer's own write passed a buyerSelfService that is not a grant this composition minted for '${action}'.`,
  );
}

const key = (moduleId: string, action: string): string => `${moduleId}\0${action}`;

/** The buyer-self-service call grants of one composition, sealed from the manifests' declarations. */
export class BuyerSelfServiceCallGrantRegistry extends KernelGrantRegistry<BuyerSelfServiceCallGrant> {
  #owners: ReadonlyMap<string, string> = new Map();

  /**
   * Judge every declared call against the owners and the caller's edges, and
   * mint one grant per declaration. Called once by `composeModules`, before the
   * first module registers, right after the owner grants' seal. A second call
   * throws.
   */
  seal(input: BuyerSelfServiceCallSealInput): void {
    if (this.isSealed) throw new Error('[buyer-self-service-call-grant] the registry is already sealed.');
    const owners = kernelGrantOwners(
      input.owners,
      (action, moduleIds) => new DuplicateBuyerSelfServiceActionError(action, [...moduleIds].sort(byCodePoint)),
    );
    const calls = [...input.calls].sort((a, b) => byCodePoint(key(a.moduleId, a.action), key(b.moduleId, b.action)));
    const grants = new Map<string, BuyerSelfServiceCallGrant>();
    for (const call of calls) {
      const owner = owners.get(call.action);
      if (owner === undefined) throw new BuyerSelfServiceCallGrantCompositionError(call.moduleId, call.action, 'undeclared', null);
      if (owner === call.moduleId) throw new BuyerSelfServiceCallGrantCompositionError(call.moduleId, call.action, 'own', owner);
      if (!call.edges.includes(owner)) throw new BuyerSelfServiceCallGrantCompositionError(call.moduleId, call.action, 'no-edge', owner);
      if (!grants.has(key(call.moduleId, call.action))) {
        grants.set(key(call.moduleId, call.action), mintKernelGrant<BuyerSelfServiceCallGrant>(call.moduleId, call.action));
      }
    }
    this.#owners = owners;
    this.install(grants);
  }

  /**
   * The call grant of `action` for `moduleId` — what
   * `ctx.buyerSelfServiceCallGrant` answers. A call the module's manifest does
   * not list refuses here.
   */
  grant(moduleId: string, action: string): BuyerSelfServiceCallGrant {
    this.#assertSealed(moduleId, action, 'grant');
    const grant = this.minted(key(moduleId, action));
    if (grant === undefined) throw new BuyerSelfServiceCallGrantCompositionError(moduleId, action, 'unlisted', this.#owners.get(action) ?? null);
    return grant;
  }

  /**
   * The owner's check of `action` — what `ctx.buyerSelfServiceCallCheck`
   * answers. Refused here unless `moduleId` owns the action. The check throws
   * `500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND` for any claim that is not a
   * call grant this registry minted for the action.
   */
  check(moduleId: string, action: string): (claim: unknown) => void {
    this.#assertSealed(moduleId, action, 'check');
    const owner = this.#owners.get(action) ?? null;
    if (owner !== moduleId) throw new BuyerSelfServiceCallGrantCompositionError(moduleId, action, 'not-owner', owner);
    return (claim) => {
      if (!this.isBound(action, claim)) throw buyerSelfServiceCallUnbound(action, claim);
    };
  }

  /** Whether `claim` is a call grant this composition minted for `action`, by identity. */
  isBound(action: string, claim: unknown): boolean {
    return this.binds(action, claim);
  }

  #assertSealed(moduleId: string, action: string, what: 'grant' | 'check'): void {
    if (!this.isSealed) {
      throw new Error(
        `[buyer-self-service-call-grant] module '${moduleId}' asked for the call ${what} of '${action}' before the composition ` +
          'sealed the declared buyer-self-service calls.',
      );
    }
  }
}
