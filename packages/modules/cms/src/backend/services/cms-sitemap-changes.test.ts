import { describe, expect, it, vi } from 'vitest';
import { createCmsSitemapChanges } from './cms-sitemap-changes.js';

/** `specs/217-sitemap-index/` T033a. */
describe('createCmsSitemapChanges', () => {
  const setup = () => {
    const notify = vi.fn();
    return { notify, changes: createCmsSitemapChanges({ source: () => ({ notify }), homePageSetting: 'home' }) };
  };
  const setting = (over: object) => ({ settingCode: 'home', salesChannelIds: [], globalValueUpdated: false, valueType: 'text', ...over });

  it('reports every page on every channel when a page changed, and nothing for a block', () => {
    const { notify, changes } = setup();
    changes.contentChanged({ kind: 'block', slugs: ['x'] });
    expect(notify).not.toHaveBeenCalled();
    changes.contentChanged({ kind: 'page', slugs: ['about'] });
    expect(notify.mock.calls).toEqual([[{ salesChannelIds: null, entityIds: null }]]);
  });

  it('reports the channels whose home page was chosen anew', () => {
    const { notify, changes } = setup();
    changes.settingChanged(setting({ settingCode: 'other', globalValueUpdated: true }));
    changes.settingChanged(setting({ salesChannelIds: ['a'] }));
    changes.settingChanged(setting({ globalValueUpdated: true }));
    expect(notify.mock.calls).toEqual([[{ salesChannelIds: ['a'], entityIds: null }], [{ salesChannelIds: null, entityIds: null }]]);
  });

  it('reports the channel a page joined or left, and ignores other entity types', () => {
    const { notify, changes } = setup();
    changes.membershipChanged({ channelId: 'a', entityType: 'product', entityId: 'p', op: 'add' });
    changes.membershipChanged({ channelId: 'a', entityType: 'cms-page', entityId: 'c', op: 'add' });
    expect(notify.mock.calls).toEqual([[{ salesChannelIds: ['a'], entityIds: null }]]);
  });
});
