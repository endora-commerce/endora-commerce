/**
 * The base both kernel-minted Command grants share
 * (`specs/189-command-middleware/` D-296.12, D-296.14): the erasure grant
 * (`erasure-grant.ts`) and the buyer-self-service grant
 * (`buyer-self-service-grant.ts`). Host-internal: neither the type nor the
 * registry here is published, and no module names this file.
 *
 * What is shared is the binding, not a type. Each grant kind has its own
 * nominal interface and its own registry, so one kind is never accepted where
 * the other is asked for; a registry binds a grant when it is **the very
 * object** that registry minted for the action — identity, never shape — so a
 * copy, a grant of another kind and a grant another composition minted all
 * fail without any field being read.
 */

/** What every grant holds: the action it was minted for, and the module that declared it. */
export interface KernelGrant {
  readonly action: string;
  readonly moduleId: string;
}

/** One declaration of an action a grant is minted for, with its declaring module. */
export interface KernelGrantDeclaration {
  readonly action: string;
  readonly moduleId: string;
}

/** A fresh, frozen grant. Only a registry mints; a module never does. */
export function mintKernelGrant<G extends KernelGrant>(moduleId: string, action: string): G {
  return Object.freeze({ action, moduleId }) as unknown as G;
}

/**
 * The owner of each declared action, in declaration order. `onConflict` builds
 * the refusal of an action two modules declare; one module declaring an action
 * twice is not a conflict.
 */
export function kernelGrantOwners(
  declarations: readonly KernelGrantDeclaration[],
  onConflict: (action: string, owners: readonly string[]) => Error,
): Map<string, string> {
  const owners = new Map<string, string>();
  for (const { action, moduleId } of declarations) {
    const owner = owners.get(action);
    if (owner !== undefined && owner !== moduleId) throw onConflict(action, [owner, moduleId]);
    owners.set(action, moduleId);
  }
  return owners;
}

export function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The minted grants of one composition, one per declared action, and the
 * identity binding the Command Bus asks. A registry installs its grants once,
 * at its seal; before that it binds nothing and declares nothing.
 */
export abstract class KernelGrantRegistry<G extends KernelGrant> {
  #sealed = false;
  #grants: ReadonlyMap<string, G> = new Map();
  #actions: ReadonlySet<string> = new Set();

  get isSealed(): boolean {
    return this.#sealed;
  }

  /** Install the one grant per declared action. Called once, by the subclass's seal. */
  protected install(grants: ReadonlyMap<string, G>): void {
    this.#grants = grants;
    this.#actions = new Set([...grants.keys()].sort(byCodePoint));
    this.#sealed = true;
  }

  /** The grant minted for `action`; undefined before the seal and for an undeclared action. */
  protected minted(action: string): G | undefined {
    return this.#grants.get(action);
  }

  /** The declared actions, in code-point order; empty before the seal. */
  actions(): ReadonlySet<string> {
    return this.#actions;
  }

  /** Whether `action` is declared in this composition. */
  isDeclared(action: string): boolean {
    return this.#grants.has(action);
  }

  /**
   * Whether `grant` is the very object this registry minted for `action`.
   * False before the seal, for an undeclared action, and for anything else —
   * `undefined`, a bare `true`, a copy, another kind's or another composition's
   * grant.
   */
  protected binds(action: string, grant: unknown): boolean {
    if (grant === undefined || grant === null) return false;
    const minted = this.#grants.get(action);
    return minted !== undefined && minted === grant && minted.action === action;
  }
}
