import type { SettingsValueChangedPayload, SitemapChange, UrlRedirectMapCompiledEvent, UrlRedirectRulesChangedEvent } from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled, type PlatformLogger, type SalesChannel } from '@endora-commerce/platform/kernel';
import { DEFAULT_ROBOTS_SETTING_CODE } from './robots-policy.js';
import type { SitemapWork } from './sitemap-work.js';
import { STOREFRONT_URL_SETTING_CODE } from './storefront-address.service.js';

/**
 * What changes a channel's whole sitemap (`specs/217-sitemap-index/research.md` R-4): the channel
 * itself, the address of its storefront, its robots default and its redirects. A page's own changes
 * are its source's to report, never a trigger here.
 *
 * A trigger asks for work by writing a row, and never does it. Each is handed back to the bus, so
 * the row is there when the save that caused it answers; a failure is logged and stays here.
 */
export interface SitemapChannelTriggers {
  /** `sales_channels.identity_changed`, `sales_channels.lifecycle_changed`. */
  channelChanged(payload: unknown): Promise<void>;
  /** `settings.value_changed`. */
  settingChanged(payload: unknown): Promise<void>;
  /** `url_redirects.rules.changed.v1`. */
  redirectRulesChanged(payload: unknown): Promise<void>;
  /** `url_redirects.map.compiled.v1`. */
  redirectMapCompiled(payload: unknown): Promise<void>;
}

type TriggeredWork = Pick<SitemapWork, 'queued' | 'markStale' | 'requestOutdated' | 'requestRefresh'>;

export function createSitemapChannelTriggers(deps: { readonly work: () => TriggeredWork; readonly log: Pick<PlatformLogger, 'error'> }): SitemapChannelTriggers {
  const ask = async (channelIds: readonly string[] | null, run: (work: TriggeredWork) => Promise<void>): Promise<void> => {
    try {
      const work = deps.work();
      // Nothing builds in the background here: the next request looks for itself.
      if (work.queued) await run(work);
      else work.markStale(channelIds);
    } catch (err) {
      deps.log.error({ module: 'seo', event: 'seo.sitemap.trigger_failed', err }, 'seo: a sitemap build could not be requested; the 6-hour refresh covers it');
      // A trigger only writes a row, so no module that is off is met here today. Should one ever be,
      // the bus hears it, after the log above: the bus's own warning does not name the sitemap.
      rethrowIfModuleDisabled(err);
    }
  };
  /** The signature decides: a change that moves no address asks for nothing. */
  const outdated = (concerns: (channel: SalesChannel) => boolean) => ask(null, (work) => work.requestOutdated(concerns));
  const refresh = (channelIds: readonly string[] | null) => ask(channelIds, (work) => work.requestRefresh(channelIds));

  return {
    channelChanged: (payload) => {
      const { channelCode } = payload as { channelCode: string };
      return outdated((channel) => channel.code === channelCode);
    },
    settingChanged: async (payload) => {
      const { settingCode, salesChannelIds, globalValueUpdated } = payload as SettingsValueChangedPayload;
      if (settingCode !== STOREFRONT_URL_SETTING_CODE && settingCode !== DEFAULT_ROBOTS_SETTING_CODE) return;
      await outdated((channel) => globalValueUpdated || salesChannelIds.includes(channel.id));
    },
    redirectRulesChanged: (payload) => refresh((payload as UrlRedirectRulesChangedEvent).salesChannelIds),
    redirectMapCompiled: (payload) => refresh([(payload as UrlRedirectMapCompiledEvent).salesChannelId]),
  };
}

export interface SitemapPresenceWatchDeps {
  readonly isPresent: (moduleId: string) => boolean;
  readonly onPresenceInstalled: (listener: () => void) => () => void;
  readonly contributorModuleIds: () => ReadonlySet<string>;
  readonly typesOf: (moduleId: string) => readonly string[];
  readonly notify: (type: string, change: SitemapChange) => void;
  readonly work: () => TriggeredWork;
  readonly log: Pick<PlatformLogger, 'error'>;
}

/**
 * A module switched on or off (R-4). It follows the presence each process installs, not
 * `module.activation.changed`: that event leaves before the new presence is installed anywhere, so a
 * worker could answer it with the old one, and `seo`'s own subscriber is still gated when `seo` is
 * switched on. Here the process that asks already sees the change, and the last one to see it asks last.
 *
 * - `seo` on: everything it did not hear meanwhile — a refresh of every channel;
 * - `url_redirects` on or off: other addresses redirect — a refresh of every channel;
 * - a contributor on: its own types, whole. Off: nothing, its files are withheld when served.
 *
 * Runs whatever `seo`'s presence is, because it remembers it; off, it asks for nothing.
 */
export function watchSitemapPresence(deps: SitemapPresenceWatchDeps): { observe(moduleId: string): void; stop(): void } {
  const seen = new Map<string, boolean>();
  const observe = (moduleId: string): void => {
    if (!seen.has(moduleId)) seen.set(moduleId, deps.isPresent(moduleId));
  };
  /** Whether the module's presence moved since it was last seen. */
  const moved = (moduleId: string): boolean => {
    const before = seen.get(moduleId);
    const now = deps.isPresent(moduleId);
    seen.set(moduleId, now);
    return before !== undefined && before !== now;
  };
  observe('seo');
  observe('url_redirects');

  const refreshEveryChannel = async (reactivated: boolean): Promise<void> => {
    try {
      const work = deps.work();
      if (!work.queued) return work.markStale(null);
      if (reactivated) await work.requestOutdated(() => true);
      await work.requestRefresh(null);
    } catch (err) {
      // Nobody waits for this work, so nothing may leave it: a rejection would end the process.
      deps.log.error({ module: 'seo', event: 'seo.sitemap.trigger_failed', err }, 'seo: a sitemap refresh could not be requested; the 6-hour refresh covers it');
    }
  };

  const stop = deps.onPresenceInstalled(() => {
    const seoMoved = moved('seo');
    const redirectsMoved = moved('url_redirects');
    const contributorsOn = [...deps.contributorModuleIds()].filter((id) => moved(id) && deps.isPresent(id));
    if (!deps.isPresent('seo')) return;
    if (seoMoved || redirectsMoved) {
      void refreshEveryChannel(seoMoved);
      return;
    }
    for (const id of contributorsOn) for (const type of deps.typesOf(id)) deps.notify(type, { salesChannelIds: null, entityIds: null });
  });
  return { observe, stop };
}
