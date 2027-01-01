import { workerVersionOf } from './worker-version';

/**
 * What a page does when a service worker takes it over (issue #4017).
 *
 * It never reloads on its own: a page someone is working in keeps what they typed and what the page
 * did (a verification link, a sign-in under way). A worker of the page's own build — the first one a
 * browser installs, or the one replacing a worker of an earlier build on the first page of the new
 * one — needs nothing. A worker of a newer build taking over a page of an older one means the page's
 * scripts are behind: `stale` offers the reload (its chunks keep loading from the worker's copy of the
 * build before). `accepted` says that the visitor asked for the update, and then the page reloads.
 */
export function reloadOnUpdate(
  workers: Pick<ServiceWorkerContainer, 'controller' | 'addEventListener' | 'removeEventListener'>,
  page: {
    readonly version: string;
    readonly reload: () => void;
    readonly stale: () => void;
    readonly accepted?: () => boolean;
  },
): () => void {
  let reloading = false;
  let offered = false;
  const onChange = (): void => {
    if (page.accepted?.()) {
      if (reloading) return;
      reloading = true;
      page.reload();
      return;
    }
    const controller = workers.controller;
    if (controller === null || workerVersionOf(controller.scriptURL) === page.version || offered) return;
    offered = true;
    page.stale();
  };
  workers.addEventListener('controllerchange', onChange);
  return () => workers.removeEventListener('controllerchange', onChange);
}
