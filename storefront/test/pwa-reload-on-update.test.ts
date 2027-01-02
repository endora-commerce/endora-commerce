import { describe, expect, it, vi } from 'vitest';
import { reloadOnUpdate } from '../lib/pwa/reload-on-update';
import { workerRegistrationUrl, workerVersionOf } from '../lib/pwa/worker-version';

/**
 * The page's side of `navigator.serviceWorker`: who controls it, and the event when that changes.
 * The page was served by build `B`.
 */
function page(controller: string | null, accepted: () => boolean = () => false) {
  const workers = Object.assign(new EventTarget(), {
    controller: controller === null ? null : ({ scriptURL: `https://shop.example${workerRegistrationUrl(controller)}` } as ServiceWorker),
  });
  const reload = vi.fn();
  const stale = vi.fn();
  const stop = reloadOnUpdate(workers as unknown as ServiceWorkerContainer, { version: 'B', reload, stale, accepted });
  const takeOver = (by: string) => {
    workers.controller = { scriptURL: `https://shop.example${workerRegistrationUrl(by)}` } as ServiceWorker;
    workers.dispatchEvent(new Event('controllerchange'));
  };
  return { reload, stale, stop, takeOver };
}

describe('a new service worker taking the page over (issue #4017)', () => {
  it('leaves a first visit alone: the first worker takes the page over without a reload', () => {
    const { reload, stale, takeOver } = page(null);
    takeOver('B');
    expect(reload).not.toHaveBeenCalled();
    expect(stale).not.toHaveBeenCalled();
  });

  it('leaves a page of the new build alone when its worker replaces an older one', () => {
    const { reload, stale, takeOver } = page('v1');
    takeOver('B');
    expect(reload).not.toHaveBeenCalled();
    expect(stale).not.toHaveBeenCalled();
  });

  it('never reloads a page of an older build on its own, and says a new version is there', () => {
    const { reload, stale, takeOver } = page('B');
    takeOver('C');
    takeOver('D');
    expect(reload).not.toHaveBeenCalled();
    expect(stale).toHaveBeenCalledTimes(1);
  });

  it('reloads once when the visitor asked for the update', () => {
    const { reload, takeOver } = page('B', () => true);
    takeOver('C');
    takeOver('C');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('stops listening with the component', () => {
    const { reload, stale, stop, takeOver } = page('B', () => true);
    stop();
    takeOver('C');
    expect(reload).not.toHaveBeenCalled();
    expect(stale).not.toHaveBeenCalled();
  });
});

describe('the worker address carries the build version', () => {
  it('round-trips the version through the registration address', () => {
    expect(workerVersionOf(`https://shop.example${workerRegistrationUrl('a b/c')}`)).toBe('a b/c');
  });

  it('reads an address of a worker registered before the fix as its version, else v1', () => {
    expect(workerVersionOf('https://shop.example/service-worker.js?v=v1')).toBe('v1');
    expect(workerVersionOf('https://shop.example/service-worker.js')).toBe('v1');
  });

  it('marks the address as one whose pages let a newer worker take over silently', () => {
    expect(new URL(workerRegistrationUrl('B'), 'https://shop.example').searchParams.get('takeover')).toBe('1');
  });
});
