import { describe, expect, it, vi } from 'vitest';
import { reloadOnUpdate } from '../lib/pwa/reload-on-update';

/** The page's side of `navigator.serviceWorker`: who controls it, and the event when that changes. */
function page(controller: ServiceWorker | null, accepted?: () => boolean) {
  const workers = Object.assign(new EventTarget(), { controller }) as unknown as ServiceWorkerContainer;
  const reload = vi.fn();
  const stop = reloadOnUpdate(workers, reload, accepted);
  return { reload, stop, takeOver: () => workers.dispatchEvent(new Event('controllerchange')) };
}
const WORKER = {} as ServiceWorker;

describe('reloading the page for a new service worker', () => {
  it('leaves a first visit alone: the first worker takes the page over without a reload', () => {
    const { reload, takeOver } = page(null);
    takeOver();
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads once when a newer worker replaces the one in control', () => {
    const { reload, takeOver } = page(WORKER);
    takeOver();
    takeOver();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads for an update that comes later in the first visit', () => {
    const { reload, takeOver } = page(null);
    takeOver();
    takeOver();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads when the visitor asked for the update on a page no worker controls', () => {
    const { reload, takeOver } = page(null, () => true);
    takeOver();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('stops listening with the component', () => {
    const { reload, stop, takeOver } = page(WORKER);
    stop();
    takeOver();
    expect(reload).not.toHaveBeenCalled();
  });
});
