/**
 * Browser admin trees that `check:entry-presence` and `check:entry-scope` leave
 * out of their population (issue #2367).
 *
 * Skip by **position** relative to the walk root — never by the bare directory
 * name `admin`, which would hide a real backend timer under
 * `src/backend/admin/` or `src/backend/routes/admin/`.
 */
import { relative, sep } from 'node:path';

/**
 * True when `absoluteDir` is the module's browser admin tree under `walkRoot`:
 * - `admin` or `src/admin` (package `src/` root, or package root + `src/admin`);
 * - `apps/<deployment>/modules/<id>/admin` (overlay module admin next to
 *   `backend.ts` when the walk root is the application's `src/`).
 */
export function isClientAdminDirectory(walkRoot: string, absoluteDir: string): boolean {
  const rel = relative(walkRoot, absoluteDir).split(sep).join('/');
  if (rel === 'admin' || rel === 'src/admin') return true;
  return /^apps\/[^/]+\/modules\/[^/]+\/admin$/.test(rel);
}
