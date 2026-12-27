import { TASK_LINK_KINDS, type TaskLinkKind, type TaskRecordLookupPurpose } from '@endora-commerce/contracts';
import { useAuth, useModulePresence } from '@endora-commerce/admin-kit/lib';

/**
 * The module that owns each kind a Task may be linked to, and the codes it asks for, by purpose:
 * `link` — linking one of its records; `filter` — reading one, to filter the list by it. The same
 * code but for a Quote Request: linking one stays on `rfqs:handle`, reading one also accepts
 * `rfqs:read` (issue #3238). Any one code of a list is enough.
 */
const OWNER: Readonly<
  Record<TaskLinkKind, { module: string; permissions: Readonly<Record<TaskRecordLookupPurpose, readonly string[]>> }>
> = {
  opportunity: { module: 'crm', permissions: { link: ['crm:read'], filter: ['crm:read'] } },
  order: { module: 'orders', permissions: { link: ['orders:read'], filter: ['orders:read'] } },
  quote_request: {
    module: 'quote_requests',
    permissions: { link: ['rfqs:handle'], filter: ['rfqs:read', 'rfqs:handle'] },
  },
};

function useKinds(purpose: TaskRecordLookupPurpose): TaskLinkKind[] {
  const { isPresent } = useModulePresence();
  const { hasPermission } = useAuth();
  return TASK_LINK_KINDS.filter(
    (kind) => isPresent(OWNER[kind].module) && OWNER[kind].permissions[purpose].some((code) => hasPermission(code)),
  );
}

/** The kinds of record this writer may link a Task to: their module is on, and the writer holds the code linking asks. */
export function useLinkableKinds(): TaskLinkKind[] {
  return useKinds('link');
}

/** The kinds of linked record this reader may filter the list by: their module is on, and the reader may read them. */
export function useFilterableKinds(): TaskLinkKind[] {
  return useKinds('filter');
}
