import { resolve } from '@endora-commerce/admin-kit/i18n';
import type { Bundle, TranslationLanguage } from '@endora-commerce/admin-kit/i18n';

/**
 * A permission code's label as the role editor shows it, for the screen that tells an operator
 * which permission their role lacks (issue #3555).
 *
 * The role editor reads the catalogue from `GET /api/v1/admin/permissions`, which only a role
 * that manages roles may call — never the operator this screen is for. Every label it shows is
 * also a bundle entry, `adminRoles.permission.<code>`, and the bundle reaches every signed-in
 * operator, so the lookup is over the bundle alone. It is the same lookup as
 * `resolvePermissionLabel` in `admin_users` (`src/admin/permission-label.ts`): the legacy `core`
 * block first, then the module namespaces in sorted order, the operator's language and then
 * English. A code no bundle labels is shown as the code, which is still the thing to ask for.
 */
const KEY_PREFIX = 'adminRoles.permission.';
const LEGACY_SCOPE = 'core';

function scopeCarrying(bundle: Bundle | undefined, key: string): string | null {
  if (bundle === undefined) return null;
  if (bundle[LEGACY_SCOPE]?.[key] != null) return LEGACY_SCOPE;
  return (
    Object.keys(bundle)
      .filter((scope) => bundle[scope]?.[key] != null)
      .sort()[0] ?? null
  );
}

export function permissionLabel(args: {
  readonly code: string;
  readonly language: TranslationLanguage;
  readonly bundle: Bundle;
  readonly fallbackBundle?: Bundle | undefined;
}): string {
  const key = `${KEY_PREFIX}${args.code}`;
  const scope = scopeCarrying(args.bundle, key) ?? scopeCarrying(args.fallbackBundle, key);
  if (scope === null) return args.code;
  const result = resolve({
    scope,
    key,
    language: args.language,
    bundle: args.bundle,
    ...(args.fallbackBundle !== undefined ? { fallbackBundle: args.fallbackBundle } : {}),
  });
  return result.outcome === 'placeholder' ? args.code : result.value;
}
