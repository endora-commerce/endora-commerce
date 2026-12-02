import { AsyncLocalStorage } from 'node:async_hooks';
import type { AdminPermissionChecker } from '../../kernel/ports/require-admin.js';

/**
 * The composed `admin_roles` checker a `beforeCommit` hook asks a field's
 * `writePermission` of (issue #2103, `specs/193-admin-form-extensions/` FR-061).
 *
 * The field-rule check is handed its checker by the form registry the
 * composition root builds. `fieldSlotHook` is built by a module while it
 * registers, before any container answers, so the Command Bus hands it the
 * same checker here, around each hook it runs — the form registry's, read off
 * the field-rule check source the hook registry carries.
 *
 * Platform-internal: on no barrel. `undefined` outside a hook, or for a bus
 * whose hook registry carries no field-rule check source.
 */
export type FieldPermissionChecker = () => AdminPermissionChecker | undefined;

const storage = new AsyncLocalStorage<FieldPermissionChecker | undefined>();

/** The checker the running hook asks a `writePermission` of, or `undefined`. */
export function currentFieldPermissionChecker(): FieldPermissionChecker | undefined {
  return storage.getStore();
}

/** Run `fn` with `checker` as the hook's permission checker. The bus calls it. */
export function runWithFieldPermissionChecker<T>(checker: FieldPermissionChecker | undefined, fn: () => T): T {
  return storage.run(checker, fn);
}
