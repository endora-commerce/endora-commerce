import { ERROR_CODES, type PermissionReadPort } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { actingAdminUserId } from './opportunity-assignment-service.js';

/** The permission `orders` gates its own read surface with (its manifest's `orders:read`). */
export const ORDERS_READ_PERMISSION = 'orders:read';

/**
 * The codes `quote_requests` opens its admin list and detail with, either one
 * enough (issue #3238): the read-only `rfqs:read` and `rfqs:handle` — so they
 * are what "may read a Quote Request" means.
 */
export const QUOTE_REQUESTS_READ_PERMISSIONS = ['rfqs:read', 'rfqs:handle'] as const;

/**
 * The code every write of `quote_requests` asks for. Linking a Quote Request to
 * an Opportunity, and the picker it chooses from, stay on it: a link is a change
 * made about the request, not a read of it.
 */
export const QUOTE_REQUESTS_HANDLE_PERMISSION = 'rfqs:handle';

/**
 * The permission `tasks` gates its admin reads with — what "may read a Task"
 * means for a reference to one (`specs/163-projects-and-tasks/` FR-044).
 */
export const TASKS_READ_PERMISSION = 'tasks:read';

/**
 * The permission `projects` gates its Project reads with — what "may read a
 * Project" means for a reference to one (`specs/165-task-management/` R-5).
 */
export const PROJECTS_READ_PERMISSION = 'projects:read';

/**
 * This module's own read code — what "may read an Opportunity" means for a
 * question asked behind another module's gate: which Opportunities the asset
 * library may show a file of (`specs/166-asset-reference-visibility/` R-15).
 * The routes gate on it; the library's question reaches no route of this
 * module, so it is asked here.
 */
export const CRM_READ_PERMISSION = 'crm:read';

/** The permission `catalog` gates its admin product reads with. */
export const CATALOG_READ_PERMISSION = 'catalog:read';

/**
 * The permission `custom_fields` gates its definitions and values with — what
 * an Opportunity's history asks before it serves custom-field values
 * (feature 162, owner ruling P2 = a).
 */
export const CUSTOM_FIELDS_READ_PERMISSION = 'custom_fields:read';

/** Whether whoever is behind the request may read what one other module owns. */
export type OwnerReadCheck = () => Promise<boolean>;

/** The checks a service that renders another module's data is handed. */
export interface OwnerReadChecks {
  /** `orders:read` — an Order's number, status, total and currency. */
  orders: OwnerReadCheck;
  /** `rfqs:read` or `rfqs:handle` — a Quote Request's number, status and amount. */
  quoteRequests: OwnerReadCheck;
  /** `rfqs:handle` — linking a Quote Request, and offering one to link (issue #3238). */
  linkQuoteRequests: OwnerReadCheck;
  /** `catalog:read` — a Product's name. */
  products: OwnerReadCheck;
  /** `tasks:read` — a Task's number and title. */
  tasks: OwnerReadCheck;
  /** `projects:read` — a Project's number and title. */
  projects: OwnerReadCheck;
  /** `custom_fields:read` — an Opportunity's custom-field values in its history. */
  customFields: OwnerReadCheck;
}

/**
 * What a linked or mentioned document shows is its owner's data, and
 * `crm:read` is not a permission to read it
 * (`specs/143-crm-sales-opportunities/research.md` N-R3, N-R13): the number,
 * status and total of an Order are rendered only for a caller who also holds
 * `orders:read`, those of a Quote Request for one who holds `rfqs:read` or
 * `rfqs:handle`, a
 * Task's for one who holds `tasks:read`, a Project's for one who holds
 * `projects:read`, and a Product's name for one who holds
 * `catalog:read`. Anybody else sees that a
 * document is linked, or that something is mentioned, and no more. The system —
 * a subscriber, a worker — is nobody's session and is not narrowed.
 *
 * Functions rather than literals at the composition site, as the notifier is
 * and for its reason: `check:port-catches` follows the port through the value.
 */
export function createOwnerReadCheck(permissions: PermissionReadPort, permission: string | readonly string[]): OwnerReadCheck {
  const accepted: readonly string[] = typeof permission === 'string' ? [permission] : permission;
  return async () => {
    const adminUserId = actingAdminUserId();
    if (adminUserId === null) return true;
    const held = await permissions.listPermissions(adminUserId);
    return held.includes('*') || accepted.some((code) => held.includes(code));
  };
}

/**
 * 403 for a caller who asks for something of a Quote Request without the code
 * that module reads one with — or, handed {@link OwnerReadChecks.linkQuoteRequests},
 * without the code linking one asks for.
 *
 * **Asked by a service, after `quote_requests`' presence is decided — never by
 * a `requireAdmin` on a route.** That module can be switched off, and while it
 * is off its code cannot be granted to anybody: a route gate naming it would
 * answer 403 where the contract says 503 `MODULE_DISABLED`, and is the shape
 * the platform's foreign-gate sweep refuses (D-173). `orders` cannot be
 * switched off, so its code is asked on the route.
 */
export async function assertMayReadQuoteRequests(check: OwnerReadCheck, purpose: 'read' | 'link' = 'read'): Promise<void> {
  if (await check()) return;
  throw new HttpError(
    403,
    ERROR_CODES.FORBIDDEN,
    purpose === 'link'
      ? 'This needs the permission to handle quote requests as well.'
      : 'This needs the permission to view or handle quote requests as well.',
  );
}

export function createOwnerReadChecks(permissions: PermissionReadPort): OwnerReadChecks {
  return {
    orders: createOwnerReadCheck(permissions, ORDERS_READ_PERMISSION),
    quoteRequests: createOwnerReadCheck(permissions, QUOTE_REQUESTS_READ_PERMISSIONS),
    linkQuoteRequests: createOwnerReadCheck(permissions, QUOTE_REQUESTS_HANDLE_PERMISSION),
    products: createOwnerReadCheck(permissions, CATALOG_READ_PERMISSION),
    tasks: createOwnerReadCheck(permissions, TASKS_READ_PERMISSION),
    projects: createOwnerReadCheck(permissions, PROJECTS_READ_PERMISSION),
    customFields: createOwnerReadCheck(permissions, CUSTOM_FIELDS_READ_PERMISSION),
  };
}
