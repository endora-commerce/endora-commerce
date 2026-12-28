/**
 * Reloads the page once a **newer** service worker has taken it over, so its scripts match the new
 * build. The first worker a browser installs also takes the page over (`clients.claim()`), but there
 * is nothing to update then: reloading would send every page of a first visit twice, and with it
 * whatever the visitor had typed or the page had done (a verification link, a sign-in under way).
 *
 * `accepted` says that the visitor asked for the update. A page loaded past the worker (a forced
 * reload) has no controller either, and there their click must still reload it.
 */
export function reloadOnUpdate(
  workers: Pick<ServiceWorkerContainer, 'controller' | 'addEventListener' | 'removeEventListener'>,
  reload: () => void,
  accepted: () => boolean = () => false,
): () => void {
  let controlled = workers.controller !== null;
  let reloading = false;
  const onChange = (): void => {
    if (!controlled && !accepted()) {
      controlled = true;
      return;
    }
    if (reloading) return;
    reloading = true;
    reload();
  };
  workers.addEventListener('controllerchange', onChange);
  return () => workers.removeEventListener('controllerchange', onChange);
}
