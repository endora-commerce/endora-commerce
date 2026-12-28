import { describe, expect, it, vi } from 'vitest';
import { ModuleDisabledError, type SalesChannel } from '@endora-commerce/platform/kernel';
import { createSitemapChannelTriggers, watchSitemapPresence } from './sitemap-channel-triggers.js';

/**
 * `specs/217-sitemap-index/` T036 — which change asks for what. Payloads as their emitters send them:
 * `sales-channels.service.ts`, `SettingsValueChangedPayload`, `url-redirects.ts`. That an unchanged
 * signature asks for nothing is `SitemapWork.requestOutdated`'s, tested on the database.
 */
const CHANNELS = [{ id: 'id-a', code: 'a' }, { id: 'id-b', code: 'b' }] as SalesChannel[];

const setup = (queued = true) => {
  const asked: string[][] = [];
  const work = {
    queued,
    markStale: vi.fn(),
    requestOutdated: vi.fn(async (concerns: (channel: SalesChannel) => boolean) => { asked.push(CHANNELS.filter(concerns).map((c) => c.code)); }),
    requestRefresh: vi.fn(async (_ids: readonly string[] | null) => undefined),
  };
  const log = { error: vi.fn() };
  return { asked, work, log, triggers: createSitemapChannelTriggers({ work: () => work, log }) };
};
const setting = (settingCode: string, over: object) => ({ eventId: 'e', occurredAt: 'now', settingCode, salesChannelIds: [], globalValueUpdated: false, valueType: 'text', ...over });

describe('createSitemapChannelTriggers', () => {
  it('compares the one channel whose identity or lifecycle changed', async () => {
    const { asked, work, triggers } = setup();
    await triggers.channelChanged({ eventId: 'e', occurredAt: 'now', channelCode: 'b' });
    await triggers.channelChanged({ eventId: 'e', occurredAt: 'now', channelCode: 'deleted', invalidateAll: true });
    expect(asked).toEqual([['b'], []]);
    expect(work.requestRefresh).not.toHaveBeenCalled();
  });

  it.each(['sales_channels.storefront_url', 'seo.default_robots'])('compares the channels a write of %s names, or all for a platform-wide one', async (code) => {
    const { asked, triggers } = setup();
    await triggers.settingChanged(setting(code, { salesChannelIds: ['id-a'] }));
    await triggers.settingChanged(setting(code, { globalValueUpdated: true }));
    expect(asked).toEqual([['a'], ['a', 'b']]);
  });

  it('ignores every other setting', async () => {
    const { work, triggers } = setup();
    await triggers.settingChanged(setting('seo.robots_txt', { globalValueUpdated: true }));
    expect(work.requestOutdated).not.toHaveBeenCalled();
  });

  it('asks for an in-place refresh of the channels a redirect change names', async () => {
    const { work, triggers } = setup();
    await triggers.redirectRulesChanged({ eventId: 'e', occurredAt: 'now', salesChannelIds: ['id-a'] });
    await triggers.redirectRulesChanged({ eventId: 'e', occurredAt: 'now', salesChannelIds: null });
    await triggers.redirectMapCompiled({ eventId: 'e', occurredAt: 'now', salesChannelId: 'id-b' });
    expect(work.requestRefresh.mock.calls).toEqual([[['id-a']], [null], [['id-b']]]);
    expect(work.requestOutdated).not.toHaveBeenCalled();
  });

  it('logs a failure and does not fail the write that caused it', async () => {
    const { work, log, triggers } = setup();
    work.requestRefresh.mockRejectedValueOnce(new Error('database is away'));
    await triggers.redirectRulesChanged({ eventId: 'e', occurredAt: 'now', salesChannelIds: null });
    expect(log.error).toHaveBeenCalledTimes(1);
  });

  it('logs before it hands a module that is off back to the bus', async () => {
    const { work, log, triggers } = setup();
    work.requestRefresh.mockRejectedValueOnce(new ModuleDisabledError('url_redirects'));
    await expect(triggers.redirectRulesChanged({ eventId: 'e', occurredAt: 'now', salesChannelIds: null })).rejects.toBeInstanceOf(ModuleDisabledError);
    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ event: 'seo.sitemap.trigger_failed' }), expect.any(String));
  });

  it('without a queue only marks channels stale', async () => {
    const { work, triggers } = setup(false);
    await triggers.channelChanged({ channelCode: 'a' });
    await triggers.redirectMapCompiled({ salesChannelId: 'id-b' });
    expect(work.markStale.mock.calls).toEqual([[null], [['id-b']]]);
    expect(work.requestOutdated).not.toHaveBeenCalled();
    expect(work.requestRefresh).not.toHaveBeenCalled();
  });
});

describe('watchSitemapPresence', () => {
  const watch = (on: string[]) => {
    const present = new Set(on);
    let installed!: () => void;
    const base = setup();
    const notify = vi.fn();
    const contributors = new Set<string>();
    const watcher = watchSitemapPresence({
      isPresent: (id) => present.has(id),
      onPresenceInstalled: (listener) => ((installed = listener), () => undefined),
      contributorModuleIds: () => contributors,
      typesOf: (id) => (id === 'widgets' ? ['widgets', 'widget-groups'] : [id]),
      notify,
      work: () => base.work,
      log: base.log,
    });
    for (const id of ['widgets', 'gadgets']) { contributors.add(id); watcher.observe(id); }
    const flip = async (...changes: Array<[string, boolean]>) => {
      for (const [id, value] of changes) if (value) present.add(id); else present.delete(id);
      installed();
      await new Promise((resolve) => setImmediate(resolve));
    };
    return { ...base, notify, flip };
  };

  it('marks only the types of a contributor that comes on, and nothing when it goes off', async () => {
    const { flip, notify, work } = watch(['seo', 'gadgets', 'url_redirects']);
    await flip();
    expect(notify).not.toHaveBeenCalled();
    await flip(['widgets', true]);
    expect(notify.mock.calls).toEqual(['widgets', 'widget-groups'].map((type) => [type, { salesChannelIds: null, entityIds: null }]));
    await flip(['widgets', false], ['gadgets', false]);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(work.requestRefresh).not.toHaveBeenCalled();
  });

  it('refreshes every channel in place when url_redirects goes on or off', async () => {
    const { flip, work } = watch(['seo', 'url_redirects']);
    await flip(['url_redirects', false]);
    await flip(['url_redirects', true]);
    expect(work.requestRefresh.mock.calls).toEqual([[null], [null]]);
    expect(work.requestOutdated).not.toHaveBeenCalled();
  });

  it.each([new Error('database is away'), new ModuleDisabledError('cms')])('logs %s and lets nothing out: nobody waits for it', async (failure) => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const { flip, log, work } = watch(['seo', 'url_redirects']);
      work.requestRefresh.mockRejectedValueOnce(failure);
      await flip(['url_redirects', false]);
      await new Promise((resolve) => setImmediate(resolve));
      expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ event: 'seo.sitemap.trigger_failed', err: failure }), expect.any(String));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('catches up when seo comes back on, and asks for nothing while it is off', async () => {
    const { asked, flip, notify, work } = watch(['seo', 'url_redirects']);
    await flip(['seo', false]);
    await flip(['widgets', true], ['url_redirects', false]);
    expect(work.requestRefresh).not.toHaveBeenCalled();
    await flip(['seo', true]);
    expect(asked).toEqual([['a', 'b']]);
    expect(work.requestRefresh.mock.calls).toEqual([[null]]);
    expect(notify).not.toHaveBeenCalled();
  });
});
