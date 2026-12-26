import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  ObjectStoragePort,
  ReturnStoredFilePort,
  StoredFileRef,
  StoredFileRemoval,
} from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { ReturnCaseAttachment } from '../entities/return-case-attachment.entity.js';
import { isAlreadyGone } from './return-erasure-service.js';

/** Every file of this module is stored under this key prefix. */
const OWN_PREFIX = 'returns/';

/** `returnStoredFilePort` (issue #2700): the files whose attachment rows a demo reset has deleted. */
export class ReturnStoredFileService implements ReturnStoredFilePort {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly storage: Pick<ObjectStoragePort, 'getForBackend'>,
  ) {}

  async removeStoredFiles(files: readonly StoredFileRef[]): Promise<StoredFileRemoval> {
    if (files.length === 0) return { removed: 0, kept: [] };
    const rows = await this.emFactory().find(
      ReturnCaseAttachment,
      { storageLocator: { $in: files.map((file) => file.locator) } },
      { fields: ['storageLocator'] },
    );
    const named = new Set(rows.map((row) => row.storageLocator));
    const kept: (StoredFileRef & { reason: string })[] = [];
    let removed = 0;
    for (const { backend, locator } of files) {
      const reason = !locator.startsWith(OWN_PREFIX)
        ? 'it is not a file of a return case'
        : named.has(locator)
          ? 'an attachment still names it'
          : await this.remove(backend, locator);
      if (reason === null) removed += 1;
      else kept.push({ backend, locator, reason });
    }
    return { removed, kept };
  }

  /** `null` once the file is gone, otherwise why it is not. */
  private async remove(backend: string, locator: string): Promise<string | null> {
    try {
      const store = await this.storage.getForBackend(backend as never);
      await store.delete({ locator });
      return null;
    } catch (error) {
      rethrowIfModuleDisabled(error);
      if (isAlreadyGone(error)) return null;
      return error instanceof Error ? error.message : String(error);
    }
  }
}
