import type { CmsContentChange, SettingsValueChangedPayload, SitemapChange } from '@endora-commerce/contracts';

/**
 * When a channel's CMS pages change, as the `cms` sitemap source reports it
 * (`specs/217-sitemap-index/research.md` R-4). Always the whole type: a page's address holds its
 * parents' slugs, so one page's change moves the pages below it.
 */
export interface CmsSitemapChanges {
  /** `cms.content_changed.v1`. */
  contentChanged(payload: unknown): void;
  /** `settings.value_changed`: the page chosen as home leaves the file and the former one enters it. */
  settingChanged(payload: unknown): void;
  /** `sales_channels.membership_changed`. */
  membershipChanged(payload: unknown): void;
}

export function createCmsSitemapChanges(input: {
  readonly source: () => { notify(change: SitemapChange): void };
  readonly homePageSetting: string;
}): CmsSitemapChanges {
  const whole = (salesChannelIds: readonly string[] | null) => input.source().notify({ salesChannelIds, entityIds: null });
  return {
    contentChanged(payload) {
      if ((payload as CmsContentChange).kind === 'page') whole(null);
    },
    settingChanged(payload) {
      const { settingCode, salesChannelIds, globalValueUpdated } = payload as SettingsValueChangedPayload;
      if (settingCode === input.homePageSetting) whole(globalValueUpdated ? null : salesChannelIds);
    },
    membershipChanged(payload) {
      const { entityType, channelId } = payload as { entityType?: unknown; channelId?: unknown };
      if (entityType === 'cms-page' && typeof channelId === 'string') whole([channelId]);
    },
  };
}
