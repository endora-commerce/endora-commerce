// Issue #2619 — placeholder; the implementation follows the failing tests.

import type { StorageAdapterSelfCheck } from './storage-adapter.js';

export interface BootCheckedAdapter {
  readonly code: string;
  readonly baseDir?: string;
  selfCheck(): Promise<StorageAdapterSelfCheck>;
}

export interface BootStorageCheckDeps {
  getActive(): Promise<BootCheckedAdapter>;
  log: { error(obj: object, msg: string): void };
  processIds?: () => { uid: number | undefined; gid: number | undefined };
}

export async function runBootStorageCheck(_deps: BootStorageCheckDeps): Promise<void> {
  throw new Error('not implemented');
}
