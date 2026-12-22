import { describe, expect, it } from 'vitest';
import { forgetMapsOnReactivation } from './reactivation.js';

/** `specs/213-url-redirects/` T038, review of PR #2735 (S3). */
describe('forgetMapsOnReactivation', () => {
  function harness(initiallyPresent: boolean) {
    let present = initiallyPresent;
    const listeners: Array<() => void> = [];
    let forgotten = 0;
    const stop = forgetMapsOnReactivation({
      isPresent: () => present,
      onPresenceInstalled: (listener) => {
        listeners.push(listener);
        return () => listeners.splice(listeners.indexOf(listener), 1);
      },
      forgetAll: async () => {
        forgotten += 1;
      },
      log: { warn: () => undefined },
    });
    const install = (next: boolean) => {
      present = next;
      for (const listener of [...listeners]) listener();
    };
    return { install, forgotten: () => forgotten, stop };
  }

  it('drops the maps once on each change from off to on, and on no other install', () => {
    const h = harness(true);
    h.install(true);
    h.install(false);
    h.install(false);
    expect(h.forgotten()).toBe(0);
    h.install(true);
    h.install(true);
    expect(h.forgotten()).toBe(1);
    h.install(false);
    h.install(true);
    expect(h.forgotten()).toBe(2);
  });

  it('acts on the first install that finds a process started while off switched on', () => {
    const h = harness(false);
    h.install(true);
    expect(h.forgotten()).toBe(1);
  });

  it('stops listening when unsubscribed', () => {
    const h = harness(false);
    h.stop();
    h.install(true);
    expect(h.forgotten()).toBe(0);
  });
});
