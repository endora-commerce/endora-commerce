import { LockMode, UniqueConstraintViolationException } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  CRM_EVENTS,
  ERROR_CODES,
  type CreateOpportunityLinkRequest,
  type CustomFieldCarryPort,
  type OpportunityDocumentKind,
  type OpportunityDocumentLinkedEvent,
  type OpportunityLink,
  type OpportunityLinkSource,
  type OrderReadPort,
  type OrderRecord,
} from '@endora-commerce/contracts';
import { withCallerOptions, type CallerOptions, type CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';
import { CrmOpportunity } from '../entities/crm-opportunity.entity.js';
import { CrmOpportunityLink } from '../entities/crm-opportunity-link.entity.js';
import type { CrmQuoteRequestDocument, CrmQuoteRequests } from './crm-quote-requests.js';
import type { QuoteLedGuard } from './quote-led-guard.js';
import { isQuoteLedSystem, type QuoteLedSystem } from './quote-led-system.js';
import { isUuid, loadOpportunity } from './opportunity-access.js';
import { recordValueChange } from './opportunity-audit-state.js';
import { carryIntoOpportunityBestEffort, type OpportunityCarrySource } from './opportunity-custom-field-carry.js';
import { assertMayReadQuoteRequests, type OwnerReadChecks } from './owner-read-permissions.js';

export interface OpportunityLinkServiceDeps {
  /** Whether `quote_requests.visibility` hides quotes at all (`specs/222-quote-request-visibility/` FR-014). */
  quotesNarrowed: () => Promise<boolean>;
  /** `specs/209-quote-led-crm/` research R-10 — an operator's link acts are refused in the mode. */
  quoteLed?: Pick<QuoteLedGuard, 'refuseInMode'>;
  emFactory: () => EntityManager;
  commandBus: CommandBus;
  /** `orders`' read port — lazy, resolved per call. */
  orders: OrderReadPort;
  /** Quote Requests, behind their presence decision. */
  quoteRequests: CrmQuoteRequests;
  /**
   * Told after an Opportunity gained or lost a link, once the change has
   * committed — what keeps a computed value following its documents.
   */
  linksChanged: (opportunityId: string) => Promise<unknown>;
  /**
   * Whether the caller may read what a link points at, in the module that owns
   * it: without `orders:read` a linked Order shows nothing of itself, and
   * without `rfqs:read` or `rfqs:handle` neither does a linked Quote Request.
   * Linking a Quote Request asks `linkQuoteRequests` — `rfqs:handle` (issue #3238).
   */
  mayRead: Pick<OwnerReadChecks, 'orders' | 'quoteRequests' | 'linkQuoteRequests'>;
  /**
   * `custom_fields`' carry port (feature 162): a document's values the
   * Opportunity it joins receives into its empty fields. Lazy, resolved per call.
   */
  customFieldCarry: CustomFieldCarryPort;
  /** A carry that failed is said to the operator's log; the link stands (#405). */
  warn: (fields: Record<string, unknown>, message: string) => void;
}

/** What a link is rendered from: the document as the reader may see it. */
type LinkedDocument =
  | { kind: 'order'; order: OrderRecord }
  | { kind: 'quote_request'; quoteRequest: CrmQuoteRequestDocument };

/** A link written by the system rather than asked for by an administrator. */
export interface AutomaticLink {
  opportunityId: string;
  documentKind: OpportunityDocumentKind;
  documentId: string;
  linkSource: Exclude<OpportunityLinkSource, 'manual'>;
  /**
   * The joining document's custom-field values (feature 162) — given for an
   * Order joining from its Quote Request, never for an origin link (that carry
   * goes the other way) and never for a manual link.
   */
  carry?: OpportunityCarrySource;
}

function linkNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'This document is not linked to this opportunity.');
}

function alreadyLinked(opportunityId?: string): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.CRM_DOCUMENT_ALREADY_LINKED,
    'This document is already linked to an opportunity.',
    opportunityId ? { opportunityId } : undefined,
  );
}

function documentFields(document: LinkedDocument | undefined): Partial<OpportunityLink> {
  if (!document) return {};
  if (document.kind === 'order') {
    const { order } = document;
    return { number: order.businessId, status: order.status, total: order.total, currency: order.currency };
  }
  const { record, amount, currency, agreement } = document.quoteRequest;
  return {
    number: record.businessId,
    status: record.status,
    // No price on any line: no total, rather than 0.00 (issue #456).
    ...(amount !== null ? { total: amount } : {}),
    ...(currency ? { currency } : {}),
    agreement,
  };
}

function toLink(link: CrmOpportunityLink, document: LinkedDocument | undefined): OpportunityLink {
  return {
    id: link.id,
    documentKind: link.documentKind,
    documentId: link.documentId,
    available: document !== undefined,
    ...documentFields(document),
    syncStatus: link.syncStatus,
    linkSource: link.linkSource,
    createdAt: link.createdAt.toISOString(),
  };
}

/**
 * The documents linked to an Opportunity — Orders and Quote Requests
 * (`contracts/admin-api.md` §3).
 *
 * A link holds the document's id by value: the column is polymorphic, so there
 * is no foreign key, and **the owner's read port is the integrity check**. The
 * port reads under the caller's tenant scope, so an Order the caller may not
 * see does not exist for them; and an Order of another Organization than the
 * Opportunity is refused, which is what keeps a link from becoming a
 * cross-tenant window.
 *
 * A document belongs to at most one Opportunity. The unique constraint is the
 * authority for that; the look-up before the write only exists to name the
 * Opportunity that holds it.
 *
 * **Quote Requests degrade.** `quote_requests` is operator-switchable: while it
 * is off a linked Quote Request renders as unavailable, and linking one answers
 * 503 `MODULE_DISABLED` — decided from that module's presence before its port
 * is asked, never from a caught refusal. A Quote Request's status is its own:
 * `syncStatus` is stored and means nothing for one.
 */
export class OpportunityLinkService {
  constructor(private readonly deps: OpportunityLinkServiceDeps) {}

  /**
   * `crm.opportunity.link_add` — `POST /opportunities/:id/links` and
   * `opportunityCommandPort.link`; `caller` is the port's `source` and
   * `extensions`, absent on the route.
   */
  async add(
    opportunityId: string,
    input: CreateOpportunityLinkRequest,
    caller: CallerOptions = {},
  ): Promise<OpportunityLink> {
    const em = this.deps.emFactory();
    const opportunity = await loadOpportunity(em, opportunityId);
    await this.deps.quoteLed?.refuseInMode('link', opportunity.id);
    const { document, organizationId } = await this.#resolve(input.documentKind, input.documentId);
    if (organizationId !== opportunity.organizationId) {
      throw new HttpError(
        422,
        ERROR_CODES.CRM_LINK_ORGANIZATION_MISMATCH,
        'The document belongs to a different organization than the opportunity.',
      );
    }

    const holder = await em.findOne(CrmOpportunityLink, {
      documentKind: input.documentKind,
      documentId: input.documentId,
    });
    if (holder) {
      // Named only to a caller who could open it: a link is not tenant-filtered
      // by itself, so the holder is looked up again through the scoped parent.
      const visible = await em.findOne(CrmOpportunity, { id: holder.opportunityId });
      throw alreadyLinked(visible?.id);
    }

    let link: CrmOpportunityLink;
    try {
      link = await this.deps.commandBus.run(withCallerOptions({
        action: 'crm.opportunity.link_add',
        objectType: 'crm_opportunity',
        objectId: opportunity.id,
        run: async ({ em: tx, actor }) => {
          await this.deps.quoteLed?.refuseInMode('link', opportunity.id);
          const parent = await loadOpportunity(tx, opportunityId);
          const created = tx.create(CrmOpportunityLink, {
            opportunityId: parent.id,
            documentKind: input.documentKind,
            documentId: input.documentId,
            syncStatus: input.syncStatus ?? true,
            linkSource: 'manual',
            linkedByAdminUserId: actor.actorAdminUserId,
          });
          return {
            result: created,
            before: null,
            after: {
              linkId: created.id,
              documentKind: created.documentKind,
              documentId: created.documentId,
              syncStatus: created.syncStatus,
              linkSource: created.linkSource,
            },
          };
        },
        event: (created) => {
          const payload: OpportunityDocumentLinkedEvent = {
            eventId: randomUUID(),
            occurredAt: new Date().toISOString(),
            opportunityId: opportunity.id,
            organizationId: opportunity.organizationId,
            documentKind: created.documentKind,
            documentId: created.documentId,
            linkSource: created.linkSource,
          };
          return { eventName: CRM_EVENTS.DOCUMENT_LINKED, payload };
        },
      }, caller));
    } catch (error) {
      // Two requests linking one document at once: the look-up above let both
      // through and the unique constraint refused the second at commit. The
      // Command reads no other module's port, so nothing else can be mistaken
      // for this.
      if (error instanceof UniqueConstraintViolationException) throw alreadyLinked();
      throw error;
    }
    await this.deps.linksChanged(opportunity.id);
    return toLink(link, document);
  }

  /**
   * Link a document on the system's behalf — an Order placed from a linked
   * Quote Request, a document an Opportunity was created for. The caller has
   * read the document through its owner's port and holds an Opportunity of the
   * document's Organization.
   *
   * **Idempotent on the unique constraint**: a document that is already linked
   * — an event delivered twice, two handlers racing — answers `already-linked`
   * and writes nothing. The Command reads no other module's port, so nothing
   * else can be mistaken for that.
   */
  async linkAutomatically(
    link: AutomaticLink,
    /** CRM's capability (research R-10): the order joining its quote's Opportunity carries it. */
    system?: QuoteLedSystem,
  ): Promise<'linked' | 'already-linked'> {
    const existing = await this.deps
      .emFactory()
      .findOne(CrmOpportunityLink, { documentKind: link.documentKind, documentId: link.documentId });
    if (existing) return 'already-linked';
    try {
      await this.deps.commandBus.run({
        action: 'crm.opportunity.link_add',
        objectType: 'crm_opportunity',
        objectId: link.opportunityId,
        run: async ({ em }) => {
          // Research R-10 — an automatic link without CRM's capability is refused in the mode.
          if (!isQuoteLedSystem(system)) await this.deps.quoteLed?.refuseInMode('link', link.opportunityId);
          // Locked, as an edit locks it (#404): a carry plans over the
          // Opportunity's bag and writes the whole of it back, so an edit
          // committing in between would otherwise be overwritten.
          const parent = await loadOpportunity(em, link.opportunityId, { lockMode: LockMode.PESSIMISTIC_WRITE });
          const created = em.create(CrmOpportunityLink, {
            opportunityId: parent.id,
            documentKind: link.documentKind,
            documentId: link.documentId,
            syncStatus: true,
            linkSource: link.linkSource,
            linkedByAdminUserId: null,
          });
          // Feature 162 (US2-2, US2-3) — the joining document's carried values
          // fill the Opportunity's **empty** fields, in this Command, and what
          // was carried or skipped is named in this entry. A carry that fails
          // leaves the link to be made without it (#405).
          const carry = link.carry
            ? await carryIntoOpportunityBestEffort(
                this.deps.customFieldCarry,
                link.carry,
                { ...(parent.customFieldValues ?? {}) },
                (error) =>
                  this.deps.warn(
                    {
                      opportunityId: parent.id,
                      organizationId: parent.organizationId,
                      documentKind: link.documentKind,
                      documentId: link.documentId,
                      error,
                    },
                    'crm: the custom-field carry into an opportunity a document joined failed; the document is linked without it',
                  ),
              )
            : null;
          const customFieldsBefore = { ...(parent.customFieldValues ?? {}) };
          if (carry && carry.carried.length > 0) {
            parent.customFieldValues = { ...carry.values };
            // A write to the Opportunity, as an edit is: a client holding the
            // previous version must learn that it is stale.
            parent.version += 1;
          }
          // The carried values go to the Opportunity's own store; the entry
          // names the fields (#470).
          const values = recordValueChange(em, parent.id, {
            before: { customFieldValues: customFieldsBefore },
            after: { customFieldValues: { ...(parent.customFieldValues ?? {}) } },
          });
          return {
            result: { organizationId: parent.organizationId },
            before: null,
            after: {
              linkId: created.id,
              documentKind: created.documentKind,
              documentId: created.documentId,
              syncStatus: created.syncStatus,
              linkSource: created.linkSource,
              ...(carry?.after ?? {}),
              ...values,
            },
          };
        },
        event: (result) => {
          const payload: OpportunityDocumentLinkedEvent = {
            eventId: randomUUID(),
            occurredAt: new Date().toISOString(),
            opportunityId: link.opportunityId,
            organizationId: result.organizationId,
            documentKind: link.documentKind,
            documentId: link.documentId,
            linkSource: link.linkSource,
          };
          return { eventName: CRM_EVENTS.DOCUMENT_LINKED, payload };
        },
      });
    } catch (error) {
      if (error instanceof UniqueConstraintViolationException) return 'already-linked';
      throw error;
    }
    await this.deps.linksChanged(link.opportunityId);
    return 'linked';
  }

  /**
   * An Order placed from a Quote Request joins the Opportunity that Quote
   * Request is linked to (FR-027). Answers the Opportunity's id, or `null` when
   * the Order names no Quote Request or that one is linked nowhere.
   */
  async linkOrderPlacedFromQuoteRequest(order: OrderRecord, system?: QuoteLedSystem): Promise<string | null> {
    if (!order.sourceQuoteRequestId) return null;
    const source = await this.deps
      .emFactory()
      .findOne(CrmOpportunityLink, { documentKind: 'quote_request', documentId: order.sourceQuoteRequestId });
    if (!source) return null;
    // The parent as the caller may see it, and of the Order's Organization: a
    // link never crosses a tenant, whatever an Order claims it came from.
    const opportunity = await this.deps.emFactory().findOne(CrmOpportunity, { id: source.opportunityId });
    if (!opportunity || opportunity.organizationId !== order.organizationId) return null;
    await this.linkAutomatically({
      opportunityId: opportunity.id,
      documentKind: 'order',
      documentId: order.id,
      linkSource: 'quote_conversion',
      carry: { sourceType: 'order', recordId: order.id, sourceValues: order.customFieldValues ?? {} },
    }, system);
    return opportunity.id;
  }

  /** The Opportunity a document is linked to, if any — unscoped; the caller constrains what it does with it. */
  async opportunityIdOf(documentKind: OpportunityDocumentKind, documentId: string): Promise<string | null> {
    const link = await this.deps.emFactory().findOne(CrmOpportunityLink, { documentKind, documentId });
    return link?.opportunityId ?? null;
  }

  async setSyncStatus(opportunityId: string, linkId: string, syncStatus: boolean): Promise<OpportunityLink> {
    await this.#refuseHiddenQuote(opportunityId, linkId);
    const link = await this.deps.commandBus.run({
      action: 'crm.opportunity.link_sync_set',
      objectType: 'crm_opportunity',
      objectId: opportunityId,
      run: async ({ em }) => {
        await this.deps.quoteLed?.refuseInMode('link', opportunityId);
        const found = await this.#load(em, opportunityId, linkId);
        const before = { linkId: found.id, documentId: found.documentId, syncStatus: found.syncStatus };
        found.syncStatus = syncStatus;
        return { result: found, before, after: { ...before, syncStatus } };
      },
    });
    const [rendered] = await this.#render([link]);
    if (!rendered) throw linkNotFound();
    return rendered;
  }

  /** `crm.opportunity.link_remove` — the route's `DELETE …/links/:linkId` and `opportunityCommandPort.unlink`. */
  async remove(opportunityId: string, linkId: string, caller: CallerOptions = {}): Promise<void> {
    await this.#refuseHiddenQuote(opportunityId, linkId);
    await this.deps.commandBus.run(withCallerOptions({
      action: 'crm.opportunity.link_remove',
      objectType: 'crm_opportunity',
      objectId: opportunityId,
      run: async ({ em }) => {
        await this.deps.quoteLed?.refuseInMode('link', opportunityId);
        const found = await this.#load(em, opportunityId, linkId);
        const before = {
          linkId: found.id,
          documentKind: found.documentKind,
          documentId: found.documentId,
          syncStatus: found.syncStatus,
        };
        em.remove(found);
        return { result: undefined, before, after: null };
      },
    }, caller));
    await this.deps.linksChanged(opportunityId);
  }

  /** The Opportunity's links, oldest first, each rendered from its document as the reader may see it. */
  async list(opportunityId: string): Promise<OpportunityLink[]> {
    const em = this.deps.emFactory();
    const opportunity = await loadOpportunity(em, opportunityId);
    const links = await em.find(
      CrmOpportunityLink,
      { opportunityId: opportunity.id },
      { orderBy: { createdAt: 'asc', id: 'asc' } },
    );
    return this.#render(links);
  }

  /** The parent through the scoped EntityManager first, then the child by `(opportunityId, id)`. */
  async #load(em: EntityManager, opportunityId: string, linkId: string): Promise<CrmOpportunityLink> {
    const opportunity = await loadOpportunity(em, opportunityId);
    if (!isUuid(linkId)) throw linkNotFound();
    const link = await em.findOne(CrmOpportunityLink, { id: linkId, opportunityId: opportunity.id });
    if (!link) throw linkNotFound();
    return link;
  }

  /**
   * A link to a quote that exists but is hidden from the caller is not theirs to change
   * (`specs/222-quote-request-visibility/` FR-011): 404, as for a link that is not there. A link
   * whose quote is gone stays removable, which is why the system is asked second. Before the
   * Command, since a Command here reads no other module's port.
   */
  async #refuseHiddenQuote(opportunityId: string, linkId: string): Promise<void> {
    // The setting first: off, the Command alone answers, in its own order of refusals.
    if (!this.deps.quoteRequests.isPresent() || !(await this.deps.quotesNarrowed())) return;
    const link = await this.#load(this.deps.emFactory(), opportunityId, linkId);
    if (link.documentKind !== 'quote_request') return;
    if (await this.deps.quoteRequests.findRecord(link.documentId)) return;
    const exists = await withSystemScope('crm: whether a linked quote is hidden or gone', () =>
      this.deps.quoteRequests.findRecord(link.documentId),
    );
    if (exists) throw linkNotFound();
  }

  /**
   * The document a link request names, as the caller may see it, with the
   * Organization it belongs to. Missing and out of scope are one answer.
   */
  async #resolve(
    kind: OpportunityDocumentKind,
    documentId: string,
  ): Promise<{ document: LinkedDocument; organizationId: string }> {
    if (kind === 'order') {
      const order = await this.deps.orders.findById(documentId);
      if (!order) throw new HttpError(404, ERROR_CODES.CRM_DOCUMENT_NOT_FOUND, 'Order not found.');
      return { document: { kind, order }, organizationId: order.organizationId };
    }
    // Presence first. With the quote desk switched off there is nothing to
    // link to, and the answer is the one that module's own routes give.
    if (!this.deps.quoteRequests.isPresent()) throw new ModuleDisabledError('quote_requests');
    // Then the code linking a request asks for — `rfqs:handle`, which also reads
    // it: the answer to a link shows the request's number, status and amount
    // (research N-R13). A reader holding `rfqs:read` alone does not link (issue #3238).
    await assertMayReadQuoteRequests(this.deps.mayRead.linkQuoteRequests, 'link');
    const quoteRequest = await this.deps.quoteRequests.load(documentId);
    if (!quoteRequest) {
      throw new HttpError(404, ERROR_CODES.CRM_DOCUMENT_NOT_FOUND, 'Quote request not found.');
    }
    return { document: { kind, quoteRequest }, organizationId: quoteRequest.record.organizationId };
  }

  /**
   * A document the reader cannot see — gone, out of their scope, owned by a
   * module that is switched off, or one whose owner's read permission they do
   * not hold — renders as unavailable rather than failing the screen it is
   * listed on.
   */
  async #render(links: readonly CrmOpportunityLink[]): Promise<OpportunityLink[]> {
    const orderIds = links.filter((link) => link.documentKind === 'order').map((link) => link.documentId);
    // An Order's number, status and total are `orders`' to show: a caller
    // without `orders:read` sees that a document is linked, and no more.
    const orders =
      orderIds.length > 0 && (await this.deps.mayRead.orders()) ? await this.deps.orders.findByIds(orderIds) : [];
    const documents = new Map<string, LinkedDocument>(
      orders.map((order) => [`order:${order.id}`, { kind: 'order', order }]),
    );
    const quoteRequestIds = links
      .filter((link) => link.documentKind === 'quote_request')
      .map((link) => link.documentId);
    // The same rule for a Quote Request, by the code its own module reads it
    // with — asked after presence, so a switched-off owner costs no lookup.
    if (
      quoteRequestIds.length > 0 &&
      this.deps.quoteRequests.isPresent() &&
      (await this.deps.mayRead.quoteRequests())
    ) {
      for (const id of quoteRequestIds) {
        const quoteRequest = await this.deps.quoteRequests.load(id);
        if (quoteRequest) documents.set(`quote_request:${id}`, { kind: 'quote_request', quoteRequest });
      }
    }
    return links.map((link) => toLink(link, documents.get(`${link.documentKind}:${link.documentId}`)));
  }
}
