import type { ObjectStorageBackendCode, ObjectStoragePort, StoredObjectErasurePort } from '@endora-commerce/contracts';
import { erasureCaller } from '@endora-commerce/platform/kernel';
import { isObjectNotFound } from './errors.js';

/** Issue #3915 — `storedObjectErasurePort`; the contract is {@link StoredObjectErasurePort}'s. */
export class StoredObjectErasure implements StoredObjectErasurePort {
  constructor(
    private readonly storage: Pick<ObjectStoragePort, 'getForBackend'>,
    private readonly caller: typeof erasureCaller = erasureCaller,
  ) {}

  async deleteOwn({ backend, locator }: { readonly backend: string; readonly locator: string }): Promise<void> {
    const moduleId = this.caller()?.moduleId;
    if (moduleId === undefined) throw new Error('[assets_library] a stored file is deleted here only within an erasure pass.');
    const [prefix, ...path] = locator.split('/');
    // A segment such as `..` would lead out of the prefix on the local store.
    if (prefix !== moduleId || path.length === 0 || path.some((part) => /^\.{0,2}$/.test(part)) || locator.includes('\\')) {
      throw new Error(`[assets_library] '${moduleId}' asked to delete a file that is not its own; it stays.`);
    }
    const store = await this.storage.getForBackend(backend as ObjectStorageBackendCode);
    try {
      await store.delete({ locator });
    } catch (error) {
      if (!isObjectNotFound(error)) throw error;
    }
  }
}
