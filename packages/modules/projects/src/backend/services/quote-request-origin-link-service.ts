import {
  ADMIN_PERMISSION_WILDCARD,
  ERROR_CODES,
  isUuidShape,
  OriginReferenceSchema,
  type OriginReference,
  type PermissionReadPort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import type { LinkService } from './link-service.js';
import type { LinkedRecordOwners } from './linked-records.js';
import { QUOTE_REQUESTS_HANDLE_PERMISSION } from './owner-read-permissions.js';
import { PROJECTS_WRITE_PERMISSION, type ProjectAccess } from './project-access.js';

/**
 * The `origin.type` this module answers to on `rfq.created_by_admin.v1`
 * (`specs/207-new-quote-entry-points/contracts/entry-points.md` §1). The
 * Project screen's *New quote request* sends it; `quote_requests` hands it on
 * unread and does not know the word. The admin keeps its own copy in
 * `src/admin/lib/quote-request-origin.ts`; each layer's test pins its copy to
 * the same literal.
 */
export const PROJECT_ORIGIN_TYPE = 'projects_project';

/** The `source` the link Command records as its audit entry's `callerSource` (FR-009, issue #2672). */
export const QUOTE_REQUEST_ORIGIN_SOURCE = 'quote_request_origin';

/**
 * What became of a create's origin:
 *
 * - `not-ours` — no origin, or one of another module's type;
 * - `owner-absent` — `quote_requests` is not present, decided before any port
 *   is asked;
 * - `refused` — it names a Project and the link was not made;
 * - `already-linked` — the Quote Request is this Project's already (a
 *   redelivered event);
 * - `linked` — the link Command ran.
 */
export type QuoteRequestOriginOutcome = 'not-ours' | 'owner-absent' | 'refused' | 'already-linked' | 'linked';

/** Runs `fn` in the context of work done on `adminUserId`'s behalf — `withSystemScopeActingFor`. */
export type ActingFor = <T>(adminUserId: string, reason: string, fn: () => Promise<T>) => Promise<T>;

export interface QuoteRequestOriginLinkServiceDeps {
  access: Pick<ProjectAccess, 'canSeeAs'>;
  /** `admin_roles`' read port — lazy, resolved per call. */
  permissions: Pick<PermissionReadPort, 'listPermissions'>;
  owners: Pick<LinkedRecordOwners, 'isPresent'>;
  links: Pick<LinkService, 'holderOf' | 'link'>;
  actingFor: ActingFor;
  /** A refusal is said to the operator's log and to nobody else (FR-007). */
  log: Pick<PlatformLogger, 'info' | 'warn' | 'error'>;
}

const REFUSED_MESSAGE = 'projects: a quote request named a project as its origin and was not linked to it';
const FAILED_MESSAGE = 'projects: linking a quote request to the project named as its origin failed';
const LINK_REASON = 'projects: link a quote request to the project it was created from';

/**
 * What the manual link of a Quote Request asks of the caller beyond seeing the
 * Project: `projects:write` (the link route's gate) and `rfqs:handle` —
 * `QUOTE_REQUESTS_HANDLE_PERMISSION`, the code a link to a Quote Request asks
 * for (`rfqs:read` reads one and does not link it, issue #3238).
 */
const REQUIRED_PERMISSIONS = [PROJECTS_WRITE_PERMISSION, QUOTE_REQUESTS_HANDLE_PERMISSION] as const;

/**
 * The `origin` of an event payload the bus hands over untyped, or `null` when
 * the event carries none or carries something that is not one — crm's
 * `readEventOrigin`, read here so no module reaches into another.
 */
export function readEventOrigin(payload: unknown): OriginReference | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const parsed = OriginReferenceSchema.safeParse((payload as Record<string, unknown>)['origin']);
  return parsed.success ? parsed.data : null;
}

/** Whether a create event names a Project as its origin. */
export function namesProjectOrigin(payload: unknown): boolean {
  return readEventOrigin(payload)?.type === PROJECT_ORIGIN_TYPE;
}

/**
 * `specs/219-quote-base-document/` (FR-042, research R-10) — the quote a create was based on, when the
 * event names one (`baseQuoteRequestId` of `rfq.created_by_admin.v1`), else `null`.
 */
export function readBaseQuoteRequestId(payload: unknown): string | null {
  const value = readString(payload, 'baseQuoteRequestId');
  return value !== null && isUuidShape(value) ? value : null;
}

/**
 * The subscriber's one compare before any scope: a create that names a Project as its origin, or a
 * quote it was based on (whose Project it may join). Every other create costs nothing more.
 */
export function namesProjectOrBaseOrigin(payload: unknown): boolean {
  return namesProjectOrigin(payload) || readBaseQuoteRequestId(payload) !== null;
}

function readString(payload: unknown, key: string): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Links a Quote Request to the Project it was created from
 * (`specs/207-new-quote-entry-points/` FR-006 – FR-010, research R-02).
 *
 * The `origin` was typed into a create request, so it is **a claim**. It is
 * checked as **the administrator who created the Quote Request** — never as
 * the system — against every right the manual link of a Quote Request asks of
 * them at this moment:
 *
 * 1. the Project is visible to them and every Organization of it within their
 *    own reach (`ProjectAccess.canSeeAs`, which answers one bit for a
 *    missing, forged, foreign or out-of-reach Project);
 * 2. they hold `projects:write` (the link route's gate) and `rfqs:handle`;
 * 3. the link itself, run by `LinkService.link` unchanged under
 *    `withSystemScopeActingFor` that administrator: its visibility rule, its
 *    owner read check and the audit actor are theirs, and it refuses a Quote
 *    Request whose Organization is not one of the Project's, and a merged-away
 *    Project at its lock.
 *
 * A Quote Request already linked to this Project is answered `already-linked`
 * before any of these — a redelivery, logged at `info` whatever the creator
 * may do by now — and so is a concurrent delivery that lost the insert to one
 * linking it here.
 *
 * The acting context widens **reach** to the system's; step 1 restores it,
 * since a Project is visible only with every Organization in reach and the
 * Quote Request's Organization must be one of them.
 *
 * A refusal is one `warn` line and nothing else: the Quote Request stays
 * created, and its creator learns nothing about the Project from the reply.
 * A create that names no administrator links nothing.
 *
 * `specs/219-quote-base-document/` (FR-004, FR-042; research R-10) — a create with **no** Project
 * origin that names the quote it was based on joins **that** quote's Project, read with `holderOf`,
 * under every check above, as the creating administrator. An explicit Project origin wins. A base
 * quote in no Project is `not-ours`, silently; a refusal is the same one `warn` line, naming the base
 * too. The admin's Project panel says what the reply does not.
 */
export class QuoteRequestOriginLinkService {
  constructor(private readonly deps: QuoteRequestOriginLinkServiceDeps) {}

  async onCreated(payload: unknown): Promise<QuoteRequestOriginOutcome> {
    const origin = readEventOrigin(payload);
    if (origin?.type === PROJECT_ORIGIN_TYPE) return this.#linkTo(origin.id, payload, {});
    const baseQuoteRequestId = readBaseQuoteRequestId(payload);
    if (baseQuoteRequestId === null) return 'not-ours';
    // The base's Project is read only with `quote_requests` present, as every other read here.
    if (!this.deps.owners.isPresent('quote_request')) return 'owner-absent';
    const baseProjectId = await this.deps.links.holderOf('quote_request', baseQuoteRequestId);
    if (baseProjectId === null) return 'not-ours';
    return this.#linkTo(baseProjectId, payload, { baseQuoteRequestId });
  }

  /** The checks and the link of `onCreated`, for the Project the create names or its base's. */
  async #linkTo(projectId: string, payload: unknown, context: { baseQuoteRequestId?: string }): Promise<QuoteRequestOriginOutcome> {
    const origin = { id: projectId };
    const quoteRequestId = readString(payload, 'rfqId');
    const fields = {
      projectId: origin.id,
      quoteRequestId,
      organizationId: readString(payload, 'organizationId'),
      adminUserId: readString(payload, 'adminUserId'),
      ...(context.baseQuoteRequestId ? { baseQuoteRequestId: context.baseQuoteRequestId } : {}),
    };
    const refuse = (reason: string, extra: Record<string, unknown> = {}): 'refused' => {
      this.deps.log.warn({ ...fields, reason, ...extra }, REFUSED_MESSAGE);
      return 'refused';
    };

    const { adminUserId } = fields;
    if (adminUserId === null) return refuse('no-creating-administrator');
    if (quoteRequestId === null) return refuse('no-quote-request');
    if (!this.deps.owners.isPresent('quote_request')) return 'owner-absent';

    // A redelivery of a create already linked here is answered first: whatever
    // the creator may do now, the link stands, and a warning about rights
    // would describe a Quote Request that is in fact linked (FR-010).
    const holder = await this.deps.links.holderOf('quote_request', quoteRequestId);
    if (holder === origin.id) return this.#alreadyLinked(fields);

    if (!(await this.deps.access.canSeeAs(adminUserId, origin.id))) return refuse('project-not-visible');

    const held = await this.deps.permissions.listPermissions(adminUserId);
    const missingPermissions = held.includes(ADMIN_PERMISSION_WILDCARD)
      ? []
      : REQUIRED_PERMISSIONS.filter((code) => !held.includes(code));
    if (missingPermissions.length > 0) return refuse('missing-permission', { missingPermissions });

    if (holder !== null) return refuse('held-by-another-project');

    try {
      await this.deps.actingFor(adminUserId, LINK_REASON, () =>
        this.deps.links.link(
          origin.id,
          { kind: 'quote_request', recordId: quoteRequestId },
          { source: QUOTE_REQUEST_ORIGIN_SOURCE },
        ),
      );
      return 'linked';
    } catch (error) {
      // An owner switched off between the presence check and the link: a
      // presence answer, never swallowed. It extends `HttpError`, so first.
      rethrowIfModuleDisabled(error);
      // Two deliveries of one create at once: both saw no holder and the unique
      // key refused this one's insert. If the winner linked it here, it is the
      // same redelivery as above, answered the same way.
      if (
        error instanceof HttpError &&
        error.code === ERROR_CODES.PROJECT_RECORD_ALREADY_LINKED &&
        (await this.deps.links.holderOf('quote_request', quoteRequestId)) === origin.id
      ) {
        return this.#alreadyLinked(fields);
      }
      if (error instanceof HttpError) {
        return refuse('link-refused', { code: error.code, statusCode: error.statusCode, details: error.details });
      }
      // The Quote Request has committed and nobody is left to hear this.
      this.deps.log.error({ ...fields, reason: 'unexpected-error', error }, FAILED_MESSAGE);
      return 'refused';
    }
  }

  /** One `info` line: `PlatformLogger` has no debug level, and a redelivery is not a refusal. */
  #alreadyLinked(fields: Record<string, string | null>): 'already-linked' {
    this.deps.log.info({ ...fields }, 'projects: a quote request is linked to its origin project already');
    return 'already-linked';
  }
}
