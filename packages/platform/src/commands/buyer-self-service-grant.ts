import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '../http/error-envelope.js';
import { DuplicateBuyerSelfServiceActionError } from './hooks/errors.js';
import { KernelGrantRegistry, byCodePoint, kernelGrantOwners, mintKernelGrant, type KernelGrantDeclaration } from './kernel-grant.js';

/**
 * Buyer-self-service grants (`specs/189-command-middleware/` D-296.14, FR-065,
 * issue #2172).
 *
 * `Command.buyerSelfService` makes the platform's field-rule check skip a
 * buyer's own storefront write (`specs/193-admin-form-extensions/` D-300.10).
 * Before this ruling the bus checked only that **some** module's manifest
 * listed the action in `buyerSelfServiceActions`; every module takes the same
 * `commandBus`, and a Command names no issuer, so code in any installed module
 * could build a Command with another module's action, set the flag, and have
 * its write exempted. Now a claim is one only when it is the **grant** the
 * kernel minted for the action:
 *
 * - The composer seals this registry, before the first module registers, from
 *   the manifests' `buyerSelfServiceActions` — the list the root already hands
 *   the hook seal. The seal mints one frozen grant per declared action, for the
 *   module whose manifest lists it.
 * - A module asks for its grant with `ctx.buyerSelfServiceGrant(action)` and
 *   closes over it in its Command factories. The grant never enters the
 *   container. The declarations are known before registration, so the ask is
 *   judged at the call: an undeclared or another module's action refuses the
 *   composition.
 * - The bus asks {@link BuyerSelfServiceGrantRegistry.isBound} with the
 *   Command's hook key: its `buyerSelfService` must be the very object minted
 *   for that key. A bare `true`, a copy of the right shape, another module's
 *   grant and another composition's grant are refused
 *   `COMMAND_BUYER_SELF_SERVICE_UNBOUND` before admission.
 *
 * It shares the binding with the erasure grant (`kernel-grant.ts`) and is a
 * type of its own: neither grant is accepted where the other is asked for.
 * Children inherit a bound claim through the bus's lineage and need no grant
 * of their own, unless they set one.
 */

/** Nominal brand: a grant is never written by hand. */
declare const BUYER_SELF_SERVICE_GRANT: unique symbol;

/**
 * The kernel's token for one action a manifest lists in
 * `buyerSelfServiceActions`, frozen, handed to that module by
 * `ctx.buyerSelfServiceGrant(action)`. A Command carries it as
 * `Command.buyerSelfService`; the bus binds it by identity.
 */
export interface BuyerSelfServiceGrant {
  /** The action (hook key) the grant was minted for. */
  readonly action: string;
  /** The module whose manifest lists the action. */
  readonly moduleId: string;
  readonly [BUYER_SELF_SERVICE_GRANT]: true;
}

/** Why a grant was refused at composition. */
export type BuyerSelfServiceGrantRefusalReason = 'undeclared' | 'foreign';

/**
 * A module asked for a buyer-self-service grant it may not hold (D-296.14):
 * no composed manifest lists the action in `buyerSelfServiceActions`, or
 * another module's does. Thrown at the call, during composition, before the
 * boot phase.
 */
export class BuyerSelfServiceGrantCompositionError extends Error {
  constructor(
    readonly moduleId: string,
    readonly action: string,
    readonly reason: BuyerSelfServiceGrantRefusalReason,
    readonly owner: string | null,
  ) {
    const why = {
      undeclared:
        `module '${moduleId}' asked for the buyer-self-service grant of '${action}', which is not listed in any ` +
        "composed manifest's buyerSelfServiceActions. List it in the module's own manifest, or check the action for a typo.",
      foreign:
        `module '${moduleId}' asked for the buyer-self-service grant of '${action}', which is declared by '${owner}'. ` +
        'Only the module that runs an action claims buyer self-service for it; another module calls its owner’s port.',
    }[reason];
    super(`[buyer-self-service-grant] ${why}`);
    this.name = 'BuyerSelfServiceGrantCompositionError';
  }
}

/**
 * The bus's refusal of a `buyerSelfService` claim it cannot bind (500: a
 * defect, not a client error). `claim` is only read to word the message.
 */
export function buyerSelfServiceUnbound(action: string, claim: unknown): HttpError {
  return new HttpError(
    500,
    ERROR_CODES.COMMAND_BUYER_SELF_SERVICE_UNBOUND,
    claim === true
      ? `The Command '${action}' sets buyerSelfService: true, which is no longer accepted. Its owner builds it with the grant ctx.buyerSelfServiceGrant('${action}') returned.`
      : `The Command '${action}' carries a buyerSelfService that is not the grant this composition minted for '${action}'.`,
  );
}

/** The buyer-self-service grants of one composition, sealed from the manifests' declarations. */
export class BuyerSelfServiceGrantRegistry extends KernelGrantRegistry<BuyerSelfServiceGrant> {
  /**
   * Mint one grant per declared action, for the module whose manifest lists
   * it. Called once by `composeModules`, before the first module registers,
   * with `buyerSelfServiceActionsFrom(manifests)`. An action two modules list
   * refuses, as the hook seal refuses it. A second call throws.
   */
  seal(declarations: readonly KernelGrantDeclaration[]): void {
    if (this.isSealed) throw new Error('[buyer-self-service-grant] the registry is already sealed.');
    const owners = kernelGrantOwners(
      declarations,
      (action, moduleIds) => new DuplicateBuyerSelfServiceActionError(action, [...moduleIds].sort(byCodePoint)),
    );
    const grants = new Map<string, BuyerSelfServiceGrant>();
    for (const action of [...owners.keys()].sort(byCodePoint)) {
      grants.set(action, mintKernelGrant<BuyerSelfServiceGrant>(owners.get(action)!, action));
    }
    this.install(grants);
  }

  /**
   * The grant of `action` for `moduleId` — what `ctx.buyerSelfServiceGrant`
   * answers. Judged here: an undeclared or another module's action refuses.
   */
  grant(moduleId: string, action: string): BuyerSelfServiceGrant {
    if (!this.isSealed) {
      throw new Error(
        `[buyer-self-service-grant] module '${moduleId}' asked for the grant of '${action}' before the composition sealed ` +
          'the declared buyer-self-service actions.',
      );
    }
    const grant = this.minted(action);
    if (grant === undefined) throw new BuyerSelfServiceGrantCompositionError(moduleId, action, 'undeclared', null);
    if (grant.moduleId !== moduleId) throw new BuyerSelfServiceGrantCompositionError(moduleId, action, 'foreign', grant.moduleId);
    return grant;
  }

  /**
   * Whether `claim` — a Command's `buyerSelfService` — is the grant minted for
   * `action`, the Command's hook key: the same object, for that action, held
   * by the module whose manifest lists it.
   */
  isBound(action: string, claim: unknown): boolean {
    return this.binds(action, claim);
  }
}
