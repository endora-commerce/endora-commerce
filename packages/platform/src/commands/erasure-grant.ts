import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '../http/error-envelope.js';
import { KernelGrantRegistry, byCodePoint, kernelGrantOwners, mintKernelGrant } from './kernel-grant.js';

/**
 * Erasure grants (`specs/189-command-middleware/` D-296.12, FR-064, issue
 * #2171).
 *
 * A declared erasure passes a catch-all or prefix `admit` (D-296.11), and so
 * does every Command under it. Before this ruling the bus decided "this is an
 * erasure" from `command.action` alone, so any installed module could build a
 * Command named `customer_account.anonymized` and run any write, with its
 * children, past a deployment's freeze. Now an erasure is one only when it
 * carries the **grant** the kernel minted for its action:
 *
 * - The composer seals this registry from the declared erasures the sealed
 *   form registry validated, each with the module that declared it: a field
 *   set's `erasures` and a manifest's `erasureActions` (D-296.13).
 *   The seal mints one frozen grant per declared action, for its owner.
 * - A module asks for its grant with `ctx.erasureGrant(action)` while it
 *   registers and closes over it in its Command factories. The grant never
 *   enters the container. Asking for an undeclared action, or for another
 *   module's, refuses the composition.
 * - The bus asks {@link ErasureGrantRegistry.isBound}: the Command's grant must
 *   be the very object minted for the Command's own action. A copy of the right
 *   shape is not it, nor is another composition's grant.
 *
 * A declared erasure without its grant, and a grant on any other Command, is
 * refused `COMMAND_ERASURE_UNBOUND` before admission. Only a bound erasure
 * starts the lineage under which children pass catch-all admission; children
 * inherit it and need no grant of their own, unless they are erasures too.
 */

/** Nominal brand: a grant is never written by hand. */
declare const ERASURE_GRANT: unique symbol;

/**
 * The kernel's token for one declared erasure, frozen, handed to the module
 * that declared it by `ctx.erasureGrant(action)`. A Command carries it as
 * `Command.erasure`; the bus binds it by identity.
 */
export interface ErasureGrant {
  /** The erasure action the grant was minted for. */
  readonly action: string;
  /** The module that declared the erasure. */
  readonly moduleId: string;
  readonly [ERASURE_GRANT]: true;
}

/** One declared erasure, as a declaration source hands it to the seal. */
export interface ErasureDeclaration {
  readonly action: string;
  readonly moduleId: string;
}

/** Why a grant was refused at composition. */
export type ErasureGrantRefusalReason = 'undeclared' | 'foreign' | 'declared-twice';

/**
 * A module asked for a grant it may not hold (D-296.12): the action is not a
 * declared erasure, or another module declared it — or two modules declared one
 * erasure. Thrown at composition, before the boot phase.
 */
export class ErasureGrantCompositionError extends Error {
  constructor(
    readonly moduleId: string,
    readonly action: string,
    readonly reason: ErasureGrantRefusalReason,
    readonly owner: string | null,
  ) {
    const why = {
      undeclared:
        `module '${moduleId}' asked for the erasure grant of '${action}', which is not a declared erasure. ` +
        "Declare it in the module's own field-set registration (`erasures`) or, when no field set carries it, in its manifest's `erasureActions`; or check the action for a typo.",
      foreign:
        `module '${moduleId}' asked for the erasure grant of '${action}', which is declared by '${owner}'. ` +
        'Only the module that declares an erasure runs it; another module calls its owner’s port.',
      'declared-twice':
        `'${action}' is declared an erasure by both '${owner}' and '${moduleId}'. An erasure has one owner.`,
    }[reason];
    super(`[erasure-grant] ${why}`);
    this.name = 'ErasureGrantCompositionError';
  }
}

/** The bus's refusal of an erasure it cannot bind (500: a defect, not a client error). */
export function erasureUnbound(action: string, reason: 'missing' | 'forged'): HttpError {
  return new HttpError(
    500,
    ERROR_CODES.COMMAND_ERASURE_UNBOUND,
    reason === 'missing'
      ? `The Command '${action}' is a declared erasure and carries no erasure grant. Its owner builds it with the grant ctx.erasureGrant('${action}') returned.`
      : `The Command '${action}' carries an erasure grant that is not the one this composition minted for '${action}'.`,
  );
}

const key = (moduleId: string, action: string): string => `${moduleId}\0${action}`;

/**
 * The erasure grants of one composition. The binding is the shared kernel-grant
 * binding (`kernel-grant.ts`, D-296.14); what is erasure-specific is the
 * two-phase judging: erasures are declared by `ctx.fieldSets`, which a module
 * may call after it asked for its grant, so a grant asked for during
 * registration is minted at the call and judged at the seal.
 */
export class ErasureGrantRegistry extends KernelGrantRegistry<ErasureGrant> {
  /** Grants asked for during registration, per module and action; validated at the seal. */
  readonly #requested = new Map<string, ErasureGrant>();

  /**
   * The grant of `action` for `moduleId` — what `ctx.erasureGrant` answers.
   * Before the seal the erasures are not all declared yet, so the grant is
   * minted now and judged at the seal; after it, an undeclared or foreign
   * action refuses here.
   */
  grant(moduleId: string, action: string): ErasureGrant {
    if (this.isSealed) {
      const grant = this.minted(action);
      if (grant === undefined) throw new ErasureGrantCompositionError(moduleId, action, 'undeclared', null);
      if (grant.moduleId !== moduleId) throw new ErasureGrantCompositionError(moduleId, action, 'foreign', grant.moduleId);
      return grant;
    }
    const existing = this.#requested.get(key(moduleId, action));
    if (existing !== undefined) return existing;
    const grant = mintKernelGrant<ErasureGrant>(moduleId, action);
    this.#requested.set(key(moduleId, action), grant);
    return grant;
  }

  /**
   * Validate every grant asked for against the declared erasures and mint the
   * rest, one per action. Called once by `composeModules`, after the form seal
   * and before the command-middleware seal. A second call throws.
   */
  seal(declarations: readonly ErasureDeclaration[]): void {
    if (this.isSealed) throw new Error('[erasure-grant] the registry is already sealed.');
    const owners = kernelGrantOwners(
      declarations,
      (action, [owner, moduleId]) => new ErasureGrantCompositionError(moduleId!, action, 'declared-twice', owner!),
    );
    for (const grant of [...this.#requested.values()].sort((a, b) => byCodePoint(key(a.moduleId, a.action), key(b.moduleId, b.action)))) {
      const owner = owners.get(grant.action);
      if (owner === undefined) throw new ErasureGrantCompositionError(grant.moduleId, grant.action, 'undeclared', null);
      if (owner !== grant.moduleId) throw new ErasureGrantCompositionError(grant.moduleId, grant.action, 'foreign', owner);
    }
    const grants = new Map<string, ErasureGrant>();
    for (const action of [...owners.keys()].sort(byCodePoint)) {
      const owner = owners.get(action)!;
      grants.set(action, this.#requested.get(key(owner, action)) ?? mintKernelGrant<ErasureGrant>(owner, action));
    }
    this.install(grants);
  }

  /** Whether `action` is a declared erasure of this composition. */
  isErasure(action: string): boolean {
    return this.isDeclared(action);
  }

  /**
   * Whether the Command's grant is the one minted for its own action: the same
   * object (identity, not shape), for that action, held by the module that
   * declared it. False before the seal and for a Command without a grant.
   */
  isBound(command: { readonly action: string; readonly erasure?: ErasureGrant | undefined }): boolean {
    return this.binds(command.action, command.erasure);
  }
}
