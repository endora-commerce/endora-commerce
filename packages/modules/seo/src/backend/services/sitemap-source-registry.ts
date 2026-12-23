import {
  SITEMAP_TYPE_RE,
  type SeoSitemapSourceRegistry,
  type SitemapChange,
  type SitemapSource,
} from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';

/**
 * `seoSitemapSourceRegistry` — the one place sitemap types come from
 * (`specs/217-sitemap-index/contracts/sitemap-sources.md` §1, FR-080, FR-081).
 *
 * A module that owns indexable pages registers a source at boot; from then on its type is built,
 * kept fresh, withheld while the module is off and filtered like every other, with no edit here.
 * A source is accepted whether or not its contributor is present now, so switching a module on
 * needs no restart; presence is asked at enumeration.
 */

/** The storefront's own pages file: rendered per request from the storefront's list, never a source. */
export const SITEMAP_PAGES_TYPE = 'pages';

export interface SitemapSourceRegistryDeps {
  readonly isPresent: (moduleId: string) => boolean;
  /** What a source's `notify` reaches, with the type it is bound to. Never throws. */
  readonly onChange: (type: string, change: SitemapChange) => void;
  /** A source of this module was accepted. */
  readonly onContributor?: (moduleId: string) => void;
  readonly log: Pick<PlatformLogger, 'error'>;
}

export class SitemapSourceRegistry implements SeoSitemapSourceRegistry {
  private readonly sources = new Map<string, SitemapSource>();

  constructor(private readonly deps: SitemapSourceRegistryDeps) {}

  register(source: SitemapSource): void {
    const { type } = source;
    if (!SITEMAP_TYPE_RE.test(type)) return this.refuse(source, 'the type is malformed');
    if (type === SITEMAP_PAGES_TYPE) return this.refuse(source, 'the type is reserved for the storefront pages');
    if (this.sources.has(type)) return this.refuse(source, 'the type is already registered');
    try {
      source.connect((change) => this.deps.onChange(type, change));
    } catch (error) {
      // Connecting only binds `notify`; what it reaches answers a module that is off by throwing.
      rethrowIfModuleDisabled(error);
      return this.refuse(source, 'the source could not be connected', error);
    }
    this.sources.set(type, source);
    this.deps.onContributor?.(source.contributorModuleId);
  }

  /** Every accepted source, by type code. */
  all(): SitemapSource[] {
    return [...this.sources.values()].sort((a, b) => (a.type < b.type ? -1 : 1));
  }

  /** The sources whose contributor is effectively present now, by type code. */
  present(): SitemapSource[] {
    return this.all().filter((source) => this.deps.isPresent(source.contributorModuleId));
  }

  get(type: string): SitemapSource | undefined {
    return this.sources.get(type);
  }

  /** The modules that contributed a source: the set an activation change is compared with. */
  contributorModuleIds(): Set<string> {
    return new Set([...this.sources.values()].map((source) => source.contributorModuleId));
  }

  registeredTypesOf(moduleId: string): string[] {
    return this.all().filter((source) => source.contributorModuleId === moduleId).map((source) => source.type);
  }

  /** A refusal is logged and never thrown: one bad contribution must not stop the shop from booting. */
  private refuse(source: SitemapSource, reason: string, error?: unknown): void {
    this.deps.log.error(
      { module: 'seo', type: source.type, contributorModuleId: source.contributorModuleId, reason, ...(error ? { err: error } : {}) },
      'seo: a sitemap source was refused; builds fail until its module registers a valid one',
    );
  }
}
