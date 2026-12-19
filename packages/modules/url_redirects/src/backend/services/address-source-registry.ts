import {
  parseUrlAddressSource,
  type UrlAddressSource,
  type UrlAddressSourceRegistryPort,
} from '@endora-commerce/contracts';

/** Answers whether a module is effectively present (both axes, Principle XVII). */
export type ModulePresenceProbe = (moduleId: string) => boolean;

/** A registered source and the module that contributed it. */
export interface AddressSourceEntry {
  readonly source: UrlAddressSource;
  readonly contributorModuleId: string;
}

/**
 * `urlAddressSourceRegistry` (`specs/213-url-redirects/` research R-19,
 * `contracts/events-and-ports.md` §3) — the generic seam every entity type a redirect may target
 * registers through: products, categories, CMS pages, blog posts, and later landing pages, with
 * no change to this module.
 *
 * A **contribution registry**, in `adminSearchProviderRegistry`'s shape: owners push from a
 * contribution-only boot hook whatever this module's effective state is, and the presence question
 * is answered **at enumeration**, keyed on the module recorded with each source. An absent owner's
 * entity type is therefore **unknown** — never **missing**: nothing is purged or re-baselined while
 * its owner is off (research R-8).
 *
 * The probe defaults to always-present so a unit test that builds its own registry keeps answering
 * about the sources it registered; the module's composition wires it to the kernel's
 * `effectiveState`.
 */
export class UrlAddressSourceRegistry implements UrlAddressSourceRegistryPort {
  readonly #entries = new Map<string, AddressSourceEntry>();

  constructor(
    private readonly isPresent: ModulePresenceProbe = () => true,
    /** Told of every accepted source — the composition subscribes to its `changeEvents` here. */
    private readonly onRegister: (entry: AddressSourceEntry) => void = () => undefined,
  ) {}

  /** Refuses an incomplete source (a `tracksMoves` one without both tracking methods) and a second source for one type. */
  register(source: UrlAddressSource, contributorModuleId: string): void {
    parseUrlAddressSource(source);
    const existing = this.#entries.get(source.entityType);
    if (existing !== undefined) {
      throw new Error(
        `url_redirects: module '${contributorModuleId}' contributed an address source for '${source.entityType}', which '${existing.contributorModuleId}' already registered`,
      );
    }
    const entry = { source, contributorModuleId };
    this.#entries.set(source.entityType, entry);
    this.onRegister(entry);
  }

  /** Sources whose contributor is effectively present, ordered by entity type. */
  list(): AddressSourceEntry[] {
    return [...this.#entries.values()]
      .filter((entry) => this.isPresent(entry.contributorModuleId))
      .sort((a, b) => (a.source.entityType < b.source.entityType ? -1 : a.source.entityType > b.source.entityType ? 1 : 0));
  }

  /**
   * Every registered source, whatever its contributor's presence — only for noticing an owner's
   * return (the reconcile's baseline, research R-8); everything else enumerates through {@link list}.
   */
  registered(): AddressSourceEntry[] {
    return [...this.#entries.values()];
  }

  /** The source of `entityType`, or `null` when none is registered or its owner is absent. */
  lookup(entityType: string): AddressSourceEntry | null {
    const entry = this.#entries.get(entityType);
    if (entry === undefined || !this.isPresent(entry.contributorModuleId)) return null;
    return entry;
  }

  /** Whether `entityType` has a source whose owner is present; `false` while the owner is absent. */
  isKnown(entityType: string): boolean {
    return this.lookup(entityType) !== null;
  }
}
