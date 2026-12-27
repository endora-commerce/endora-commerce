import type { ReactNode } from 'react';
import { Info } from 'lucide-react';
import { PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSIONS, type AdminRolePermissionsZoneProps } from '@endora-commerce/contracts';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';

const FAIL_CLOSED: ReadonlySet<string> = new Set(PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSIONS);

/**
 * `admin_users.roles.editor.permissions` — issue #3238. An unmapped role holding a code that opens
 * quote requests sees no products while the rules are on (FR-023), so the role editor says so as
 * soon as such a code is ticked, before the role is saved and whether or not it exists yet. The
 * mapping itself is the aside's and the configuration screen's; this is one sentence.
 */
export default function RolePermissionsNotice({ permissions }: AdminRolePermissionsZoneProps): ReactNode {
  const t = useTranslation('product_visibility_rules');
  if (!permissions.some((code) => FAIL_CLOSED.has(code))) return null;
  return (
    <Alert>
      <Info className="size-4" aria-hidden="true" />
      <AlertDescription>{t('roleZone.permissionsNotice')}</AlertDescription>
    </Alert>
  );
}
