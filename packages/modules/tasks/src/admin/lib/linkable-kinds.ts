import { TASK_LINK_KINDS, type TaskLinkKind } from '@endora-commerce/contracts';
import { useAuth, useModulePresence } from '@endora-commerce/admin-kit/lib';

/**
 * The module that owns each kind a Task may be linked to, and the code linking one of its records
 * asks for: the code it reads its records with, except a Quote Request's — reading one also accepts
 * `rfqs:read`, linking one stays on `rfqs:handle` (issue #3238).
 */
const OWNER: Readonly<Record<TaskLinkKind, { module: string; readPermission: string }>> = {
  opportunity: { module: 'crm', readPermission: 'crm:read' },
  order: { module: 'orders', readPermission: 'orders:read' },
  quote_request: { module: 'quote_requests', readPermission: 'rfqs:handle' },
};

/** The kinds of record this reader can look up: their module is on, and the reader holds its read code. */
export function useLinkableKinds(): TaskLinkKind[] {
  const { isPresent } = useModulePresence();
  const { hasPermission } = useAuth();
  return TASK_LINK_KINDS.filter((kind) => isPresent(OWNER[kind].module) && hasPermission(OWNER[kind].readPermission));
}
