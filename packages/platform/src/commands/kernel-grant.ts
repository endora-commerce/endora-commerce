/**
 * The base the kernel-minted grants share (`specs/189-command-middleware/`
 * D-296.12, D-296.14, D-296.15): the erasure grant (`erasure-grant.ts`), the
 * buyer-self-service grant (`buyer-self-service-grant.ts`) and the
 * buyer-self-service call grant (`buyer-self-service-call-grant.ts`).
 * Host-internal: neither the type nor the registry here is published, and no
 * module names this file.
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
 * The minted grants of one composition and the identity binding the Command
 * Bus or a port asks. A registry installs its grants once, at its seal; before
 * that it binds nothing and declares nothing.
 *
 * Each grant is installed under a **key**. The erasure and buyer-self-service
 * grants have one holder per action, so their key is the action. A
 * buyer-self-service **call** grant (`buyer-self-service-call-grant.ts`,
 * D-296.15) has one per calling module and action, so several grants bind one
 * action; the binding asks whether the claim is any of them.
 */
export abstract class KernelGrantRegistry<G extends KernelGrant> {
  #sealed = false;
  #grants: ReadonlyMap<string, G> = new Map();
  #byAction: ReadonlyMap<string, ReadonlySet<G>> = new Map();
  #actions: ReadonlySet<string> = new Set();

  get isSealed(): boolean {
    return this.#sealed;
  }

  /**
   * Install the minted grants, keyed as the subclass looks them up — by action
   * when an action has one holder. Called once, by the subclass's seal.
   */
  protected install(grants: ReadonlyMap<string, G>): void {
    const byAction = new Map<string, Set<G>>();
    for (const grant of grants.values()) {
      const bound = byAction.get(grant.action) ?? new Set<G>();
      bound.add(grant);
      byAction.set(grant.action, bound);
    }
    this.#grants = grants;
    this.#byAction = byAction;
    this.#actions = new Set([...byAction.keys()].sort(byCodePoint));
    this.#sealed = true;
  }

  /** The grant installed under `key`; undefined before the seal and for a key nothing was minted for. */
  protected minted(key: string): G | undefined {
    return this.#grants.get(key);
  }

  /** The actions a grant was minted for, in code-point order; empty before the seal. */
  actions(): ReadonlySet<string> {
    return this.#actions;
  }

  /** Whether a grant was minted for `action` in this composition. */
  isDeclared(action: string): boolean {
    return this.#byAction.has(action);
  }

  /**
   * Whether `grant` is the very object this registry minted for `action`.
   * False before the seal, for an undeclared action, and for anything else —
   * `undefined`, a bare `true`, a copy, another kind's or another composition's
   * grant. The claim is compared by identity before any field of it is read.
   */
  protected binds(action: string, grant: unknown): boolean {
    if (grant === undefined || grant === null) return false;
    const bound = this.#byAction.get(action);
    return bound !== undefined && bound.has(grant as G) && (grant as G).action === action;
  }
}
