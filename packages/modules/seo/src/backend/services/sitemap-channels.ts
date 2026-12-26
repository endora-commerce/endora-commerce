import { createHash } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  LOCAL_DEVELOPMENT_STOREFRONT,
  channelUrlLanguages,
  configuredStorefrontOrigin,
  storefrontOriginOf,
  type SitemapAdvertised,
  type SitemapSourceChannel,
} from '@endora-commerce/contracts';
import { SalesChannel, type PlatformLogger } from '@endora-commerce/platform/kernel';
import { z } from 'zod';
import { UnknownSalesChannelError } from './crawler-file-preview.service.js';
import { DEFAULT_ROBOTS_SETTING_CODE, UnknownRobotsTokenError, robotsPolicyForToken } from './robots-policy.js';
import type { StorefrontAddress, StorefrontAddressService } from './storefront-address.service.js';

/**
 * A sales channel as its sitemap sees it, and the **channel gate** — step 2 of the pipeline
 * (`specs/217-sitemap-index/research.md` R-6). The gate is asked when building, so nothing is built
 * for a channel that advertises no sitemap, and again on every serve, so closing a channel or
 * setting it to NOINDEX takes effect at once.
 */
export interface SitemapChannelContext {
  readonly channel: SitemapSourceChannel;
  readonly name: Record<string, string>;
  readonly advertised: SitemapAdvertised;
  /** The storefront address as configured, and which rung gave it. */
  readonly address: StorefrontAddress;
  /** Scheme, host and port every listed address is stamped with; no trailing slash. */
  readonly origin: string;
  /** What the served files depend on besides their entities: another value needs a new generation. */
  readonly scopeSignature: string;
}

export interface SitemapChannelSettings {
  get<T>(code: string, salesChannelId: string, schema: z.ZodType<T>): Promise<T>;
}

export interface SitemapChannelsDeps {
  readonly emFactory: () => EntityManager;
  readonly address: Pick<StorefrontAddressService, 'resolve'>;
  readonly settings: SitemapChannelSettings;
  readonly log: Pick<PlatformLogger, 'warn'>;
  readonly now?: () => number;
}

const ORIGIN_WARNING_EVERY_MS = 60 * 60_000;

export class SitemapChannels {
  private readonly originWarnedAt = new Map<string, number>();

  constructor(private readonly deps: SitemapChannelsDeps) {}

  /** Every active channel, by code. */
  async listActive(): Promise<SalesChannel[]> {
    return this.deps.emFactory().find(SalesChannel, { active: true }, { orderBy: { code: 'asc' } });
  }

  async describeById(id: string): Promise<SitemapChannelContext | null> {
    const channel = await this.deps.emFactory().findOne(SalesChannel, { id });
    return channel === null ? null : this.describe(channel);
  }

  /** Throws {@link UnknownSalesChannelError} for a code no channel has. */
  async describeByCode(code: string): Promise<SitemapChannelContext> {
    const channel = await this.deps.emFactory().findOne(SalesChannel, { code });
    if (channel === null) throw new UnknownSalesChannelError(code);
    return this.describe(channel);
  }

  async describe(channel: SalesChannel): Promise<SitemapChannelContext> {
    const address = await this.deps.address.resolve(channel.id);
    // `configuredStorefrontOrigin` is the rule `sales_channels` serves the storefront as
    // `storefrontOrigin`, which a page's canonical resolves against, so a page and its sitemap entry
    // name one host. `address` already names the rung that answered, so its value is passed alone.
    const configured =
      address.source === 'fallback' ? null : configuredStorefrontOrigin({ setting: address.url, env: null });
    const languages = channelUrlLanguages(channel).map((language) => ({
      languageCode: language.languageCode,
      prefix: language.prefixed ? language.prefix : null,
    }));
    const origin = configured ?? storefrontOriginOf(address.url) ?? LOCAL_DEVELOPMENT_STOREFRONT;
    return {
      channel: { id: channel.id, code: channel.code, languages, defaultLanguage: channel.defaultLanguage },
      name: channel.name,
      advertised: await this.advertised(channel, configured !== null),
      address,
      origin,
      scopeSignature: createHash('sha256')
        .update(JSON.stringify([origin, channel.defaultLanguage, languages.map((l) => [l.languageCode, l.prefix])]))
        .digest('hex'),
    };
  }

  private async advertised(channel: SalesChannel, originConfigured: boolean): Promise<SitemapAdvertised> {
    if (!channel.active || !channel.anonymousAccess) return 'closed';
    if (!(await this.indexable(channel))) return 'noindex';
    if (originConfigured) return 'yes';
    this.warnOriginMissing(channel);
    return 'origin_unconfigured';
  }

  /** A stored value nobody can read counts as NOINDEX, as it does for `llms.txt`; a store that cannot be asked throws. */
  private async indexable(channel: SalesChannel): Promise<boolean> {
    try {
      return robotsPolicyForToken(await this.deps.settings.get(DEFAULT_ROBOTS_SETTING_CODE, channel.id, z.unknown())).index;
    } catch (error) {
      if (!(error instanceof UnknownRobotsTokenError)) throw error;
      this.deps.log.warn(
        { module: 'seo', event: 'seo.sitemap.robots_unreadable', salesChannelId: channel.id, salesChannelCode: channel.code },
        'seo: the stored default robots value cannot be read; the channel advertises no sitemap',
      );
      return false;
    }
  }

  private warnOriginMissing(channel: SalesChannel): void {
    const now = (this.deps.now ?? Date.now)();
    if (now - (this.originWarnedAt.get(channel.id) ?? Number.NEGATIVE_INFINITY) < ORIGIN_WARNING_EVERY_MS) return;
    this.originWarnedAt.set(channel.id, now);
    this.deps.log.warn(
      { module: 'seo', event: 'seo.sitemap.origin_unconfigured', salesChannelId: channel.id, salesChannelCode: channel.code },
      'seo: no storefront address is configured for the channel, so it advertises no sitemap; set sales_channels.storefront_url or STOREFRONT_BASE_URL',
    );
  }
}
