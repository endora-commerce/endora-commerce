import { describe, expect, it } from 'vitest';
import { forgetMapsOnPresenceChange } from './reactivation.js';

/** `specs/213-url-redirects/` T038, review of PR #2735 (S3); issue #3068. */
describe('forgetMapsOnPresenceChange', () => {
  function harness(present: Record<string, boolean>, owners = Object.keys(present).filter((id) => id !== 'url_redirects')) {
    const state = { ...present };
    const listeners: Array<() => void> = [];
    let forgotten = 0;
    const stop = forgetMapsOnPresenceChange({
      isPresent: (id) => state[id] === true,
      onPresenceInstalled: (listener) => {
        listeners.push(listener);
        return () => listeners.splice(listeners.indexOf(listener), 1);
      },
      owners: () => owners,
      forgetAll: async () => {
        forgotten += 1;
      },
      log: { warn: () => undefined },
    });
    const install = (next: Record<string, boolean> = {}) => {
      Object.assign(state, next);
      for (const listener of [...listeners]) listener();
      const count = forgotten;
      forgotten = 0;
      return count;
    };
    return { install, owners, stop };
  }

  it('drops the maps when this module comes back on, and not when it goes off', () => {
    const h = harness({ url_redirects: true });
    expect(h.install()).toBe(0);
    expect(h.install({ url_redirects: false })).toBe(0);
    expect(h.install()).toBe(0);
    expect(h.install({ url_redirects: true })).toBe(1);
    expect(h.install()).toBe(0);
  });

  it('acts on the first install that finds a process started while off switched on', () => {
    expect(harness({ url_redirects: false }).install({ url_redirects: true })).toBe(1);
  });

  it('drops the maps when an owner of an address source goes off and when it comes back', () => {
    const h = harness({ url_redirects: true, cms: true, blog: true });
    expect(h.install()).toBe(0);
    expect(h.install({ cms: false })).toBe(1);
    expect(h.install()).toBe(0);
    expect(h.install({ cms: true })).toBe(1);
    expect(h.install({ cms: false, blog: false })).toBe(1);
  });

  it('ignores a module that owns no address source', () => {
    const h = harness({ url_redirects: true, cms: true });
    expect(h.install({ newsletter: true })).toBe(0);
  });

  it('leaves the owners changed while this module is off to its own return', () => {
    const h = harness({ url_redirects: true, cms: true });
    h.install({ url_redirects: false });
    expect(h.install({ cms: false })).toBe(0);
    expect(h.install({ url_redirects: true })).toBe(1);
    expect(h.install()).toBe(0);
  });

  it('counts an owner that registered later as changed, once: its earlier presence is unknown', () => {
    const h = harness({ url_redirects: true });
    h.owners.push('blog');
    expect(h.install({ blog: true })).toBe(1);
    expect(h.install()).toBe(0);
  });

  it('stops listening when unsubscribed', () => {
    const h = harness({ url_redirects: false });
    h.stop();
    expect(h.install({ url_redirects: true })).toBe(0);
  });
});

/**
 * Issue #3113 — the start check runs once the owners have registered: at the listener's setup for
 * those that registered before it, and on the first install for one that registers after it.
 */
describe('forgetMapsOnPresenceChange at start (issue #3113)', () => {
  function started(options: { owners: string[]; lateOwner?: string; present: Record<string, boolean> }) {
    const owners = [...options.owners];
    const listeners: Array<() => void> = [];
    const calls: string[] = [];
    const warnings: string[] = [];
    forgetMapsOnPresenceChange({
      isPresent: (id) => options.present[id] === true,
      onPresenceInstalled: (listener) => {
        listeners.push(listener);
        return () => undefined;
      },
      owners: () => owners,
      forgetAll: async () => {
        calls.push('forgetAll');
      },
      forgetChangedSinceCompile: async () => {
        calls.push(`check:${owners.join(',')}`);
      },
      log: { warn: (_obj, msg) => warnings.push(msg) },
    });
    return {
      calls,
      warnings,
      register: (id: string) => owners.push(id),
      install: () => {
        for (const listener of [...listeners]) listener();
      },
    };
  }

  it('compares the stored copies with the owners registered before the listener, at once', () => {
    const h = started({ owners: ['catalog', 'cms'], present: { url_redirects: true, catalog: true, cms: false } });
    expect(h.calls).toEqual(['check:catalog,cms']);
  });

  it('drops the maps on the first install for an owner that registered after the listener', async () => {
    const h = started({ owners: ['catalog'], present: { url_redirects: true, catalog: true, cms: false } });
    h.register('cms');
    h.install();
    await Promise.resolve();
    expect(h.calls).toEqual(['check:catalog', 'forgetAll']);
  });

  it('compares nothing while this module is off: its return drops every map', () => {
    const h = started({ owners: ['catalog'], present: { url_redirects: false, catalog: true } });
    expect(h.calls).toEqual([]);
  });

  it('logs a failed comparison and goes on', async () => {
    const warnings: string[] = [];
    forgetMapsOnPresenceChange({
      isPresent: () => true,
      onPresenceInstalled: () => () => undefined,
      owners: () => ['catalog'],
      forgetAll: async () => undefined,
      forgetChangedSinceCompile: async () => {
        throw new Error('redis down');
      },
      log: { warn: (_obj, msg) => warnings.push(msg) },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warnings).toHaveLength(1);
  });
});
