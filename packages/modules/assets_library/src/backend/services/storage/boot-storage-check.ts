// Issue #2619 — the boot-time check of the local assets directory.
//
// From 0.115.0 the backend image runs as `node`, and a `backend-assets` volume
// an earlier image created still belongs to `root`. Nothing said so until the
// first upload failed. This check runs once per process start, in the API and
// in the worker, and when the local directory cannot be written it writes one
// error line that names the path, the process's user and group ids, and the
// fix.
//
// It warns and never refuses: a boot hook that throws stops the process, and a
// deployment that cannot store new files can still serve everything else.

import type { StorageAdapterSelfCheck } from './storage-adapter.js';

/** What the check needs from the active adapter. */
export interface BootCheckedAdapter {
  readonly code: string;
  /** The local adapter's absolute root; absent on the cloud adapters. */
  readonly baseDir?: string;
  selfCheck(): Promise<StorageAdapterSelfCheck>;
}

export interface BootStorageCheckDeps {
  getActive(): Promise<BootCheckedAdapter>;
  log: { error(obj: object, msg: string): void };
  /** Injectable for tests; defaults to this process's ids. */
  processIds?: () => { uid: number | undefined; gid: number | undefined };
}

/**
 * The one-off hand-over of a volume an earlier image created as `root`, run in
 * the backend container that is already up. Not `docker compose run`: without
 * the deployment's `-p <project>` it creates fresh volumes and chowns those,
 * and without its image tag it looks for `:latest` (review on #2639).
 */
export const ASSETS_VOLUME_HANDOVER_COMMAND =
  'docker exec -u root <backend container> chown -R node:node /app/backend/var';

const defaultIds = () => ({ uid: process.getuid?.(), gid: process.getgid?.() });

export async function runBootStorageCheck(deps: BootStorageCheckDeps): Promise<void> {
  const { uid, gid } = (deps.processIds ?? defaultIds)();
  let adapter: BootCheckedAdapter;
  try {
    adapter = await deps.getActive();
  } catch (e) {
    deps.log.error(
      { uid, gid, reason: errorMessage(e) },
      `The assets storage check could not run: ${errorMessage(e)}`,
    );
    return;
  }
  if (adapter.code !== 'local') return;
  const baseDir = adapter.baseDir;
  try {
    const result = await adapter.selfCheck();
    if (result.ok) return;
    report(deps, { baseDir, uid, gid, reason: result.reason ?? 'unknown' });
  } catch (e) {
    report(deps, { baseDir, uid, gid, reason: errorMessage(e) });
  }
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function report(
  deps: BootStorageCheckDeps,
  context: { baseDir: string | undefined; uid: number | undefined; gid: number | undefined; reason: string },
): void {
  const where = context.baseDir ?? 'the local assets directory';
  deps.log.error(
    { ...context, fix: ASSETS_VOLUME_HANDOVER_COMMAND },
    `Assets cannot be stored: ${where} is not writable by this process ` +
      `(uid ${context.uid ?? 'unknown'}, gid ${context.gid ?? 'unknown'}): ${context.reason}. ` +
      'Uploads will fail until it is. If the volume was created by an image older than 0.115.0, ' +
      `hand it over once: ${ASSETS_VOLUME_HANDOVER_COMMAND} ` +
      '(`docker compose -p <project> ps backend` names the container) ' +
      '(see the 0.115.0 upgrade note, "The assets volume"). ' +
      'Alternatively, point the assets.local.base_dir setting at a directory this process can write.',
  );
}
