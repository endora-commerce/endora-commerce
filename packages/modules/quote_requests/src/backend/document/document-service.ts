import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  QUOTE_REQUEST_DOCUMENT_TYPE,
  QUOTE_REQUEST_PDF_LIMITS,
  slugify,
  type CustomerAccountReadPort,
  type DocumentRenderPort,
  type DocumentRenderResult,
  type DocumentTemplateChoices,
  type QuoteRequestDocumentChoices,
  type QuoteRequestDocumentData,
  type QuoteRequestPdfSendRequest,
  type QuoteRequestPdfSendResult,
  type SalesRepAssignmentPort,
  type TransactionalEmailSender,
  isUuidShape,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import {
  makeSendDocumentCommand,
  assertSharedForSend,
  makeSetDocumentTemplateCommand,
  type DocumentCommandDeps,
} from '../commands/document-template-commands.js';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { QuoteRequestEvent } from '../entities/quote-request-event.entity.js';
import { QuoteRequestRevision } from '../entities/quote-request-revision.entity.js';
import { loadArrangedQuoteLines, toLineGroup } from '../services/line-order.js';
import { loadQuoteSeparators, orderSeparators, toSeparatorReply } from '../services/quote-separators.js';
import type { AdminContext } from '../services/rfq-admin-service.js';
import type { QuoteRequestOperator } from '../commands/quote-request-admin-commands.js';
import { submissionRecordProposals } from '../services/draft-guard.js';
import { adminCanSeeOrganization } from '../services/admin-org-visibility.js';
import type { QuoteVisibility } from '../services/quote-visibility.js';
import { formatQuoteDate } from './blocks/types.js';
import type { QuoteDocumentDataBuilder } from './data-builder.js';

/**
 * The quote PDF's admin operations — the choices, remembering a template, the
 * download and the e-mail (`contracts/quote-request-document.md` §6, §7, §7b).
 *
 * **Visibility first**, on every one: the quote is read and refused as an
 * unknown id when the administrator may not see its organisation — the rule
 * the quote's own detail route applies — before the facility is asked anything.
 * The data is built under that administrator, so no template can widen what a
 * PDF shows (FR-009).
 *
 * `documentRenderPort` is resolved per call and never probed or caught: while
 * document templates are off it answers `MODULE_DISABLED`, which is the off
 * state of every operation here (`refuses-without`, FR-060).
 */

export interface QuoteRequestDocumentServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly salesRepScope: Pick<SalesRepAssignmentPort, 'canSeeOrganization'>;
  readonly quoteVisibility: Pick<QuoteVisibility, 'sees'>;
  readonly renderPort: () => Pick<DocumentRenderPort, 'render' | 'listChoices'>;
  readonly builder: QuoteDocumentDataBuilder;
  readonly customerAccounts: Pick<CustomerAccountReadPort, 'findById'>;
  readonly sender: () => TransactionalEmailSender | undefined;
  readonly log: (message: string, context: Record<string, unknown>) => void;
  /** The time zone a channel's dates are written in (issue #2991). */
  readonly timeZone: (salesChannelId: string | null) => Promise<string>;
  /** Injectable for the contract suite; the product limit is `QUOTE_REQUEST_PDF_LIMITS`. */
  readonly maxAttachmentBytes?: () => number;
}

export interface RenderedQuotePdf {
  readonly result: DocumentRenderResult;
  readonly fileName: string;
  readonly templateName: string | null;
}

/** A file name a browser and a mail client accept: the quote's number as the shared slug, `.pdf`. */
export function quotePdfFileName(businessId: string): string {
  return `${slugify(businessId, { preserve: '_', maxLength: 120, fallback: 'quote-request' })}.pdf`;
}

export class QuoteRequestDocumentService {
  constructor(private readonly deps: QuoteRequestDocumentServiceDeps) {}

  private async findVisible(em: EntityManager, ctx: Pick<QuoteRequestOperator, 'adminUserId'>, id: string): Promise<QuoteRequest> {
    const notFound = () => new HttpError(404, ERROR_CODES.NOT_FOUND, 'Quote Request not found.');
    if (!isUuidShape(id)) throw notFound();
    const quote = await em.findOne(QuoteRequest, { id });
    if (!quote) throw notFound();
    // The detail's two rules: a sales representative's reach (issue #957) and the visibility setting.
    if (!(await adminCanSeeOrganization(this.deps.salesRepScope, ctx.adminUserId, quote.organizationId))) {
      throw notFound();
    }
    if (!(await this.deps.quoteVisibility.sees(quote))) throw notFound();
    return quote;
  }

  private listChoices(salesChannelId: string | null): Promise<DocumentTemplateChoices> {
    return this.deps.renderPort().listChoices({ documentType: QUOTE_REQUEST_DOCUMENT_TYPE, salesChannelId });
  }

  private commandDeps(choices?: DocumentTemplateChoices): DocumentCommandDeps {
    return {
      salesRepScope: this.deps.salesRepScope,
      quoteVisibility: this.deps.quoteVisibility,
      listChoices: choices ? async () => choices : (salesChannelId) => this.listChoices(salesChannelId),
      sender: this.deps.sender,
      log: this.deps.log,
    };
  }

  /** Route Q1 — what the export and send dialogs offer and preselect. */
  async choices(ctx: AdminContext, id: string): Promise<QuoteRequestDocumentChoices> {
    const em = this.deps.emFactory();
    const quote = await this.findVisible(em, ctx, id);
    const choices = await this.listChoices(quote.salesChannelId ?? null);
    const remembered = quote.documentTemplateId ?? null;
    const requester = await this.deps.customerAccounts.findById(quote.customerAccountId);
    const suggestedLanguage = await this.deps.builder.suggestedLanguage(
      quote.salesChannelId,
      requester?.preferredLanguage,
    );
    return {
      templates: choices.templates.map((template) => ({ ...template, languages: [...template.languages] })),
      rememberedTemplateId: remembered,
      rememberedTemplateMissing: remembered !== null && !choices.templates.some((t) => t.id === remembered),
      effectiveDefaultId: choices.effectiveDefaultId,
      builtInLanguages: await this.deps.builder.builtInLanguages(quote.salesChannelId, choices.builtInLanguages),
      suggestedLanguage,
      requesterEmail: requester?.email ?? null,
    };
  }

  /** Route Q2 — remember (or forget) the quote's template; audited, never the offer's version. */
  async remember(ctx: AdminContext, id: string, documentTemplateId: string | null): Promise<{ documentTemplateId: string | null }> {
    const em = this.deps.emFactory();
    const quote = await this.findVisible(em, ctx, id);
    // Asked first so a switched-off facility answers 503 for forgetting too.
    const choices = await this.listChoices(quote.salesChannelId ?? null);
    return this.deps.commandBus.run(
      makeSetDocumentTemplateCommand({ quoteRequestId: id, documentTemplateId }, this.commandDeps(choices)),
    );
  }

  /**
   * Route Q3's render, shared by the send (Q4): an explicit template that
   * differs from the remembered one is remembered first (FR-005); then the
   * quote's **current** data is built in the language and rendered with the
   * explicit, else the remembered, else the default template.
   */
  async render(
    ctx: Pick<QuoteRequestOperator, 'adminUserId'>,
    id: string,
    input: { readonly templateId?: string | undefined; readonly language?: string | undefined },
    options: { source?: string | undefined; extensions?: Readonly<Record<string, unknown>> | undefined } = {},
  ): Promise<RenderedQuotePdf & { quote: QuoteRequest; language: string; data: QuoteRequestDocumentData }> {
    const em = this.deps.emFactory();
    const quote = await this.findVisible(em, ctx, id);
    const choices = await this.listChoices(quote.salesChannelId ?? null);
    if (input.templateId !== undefined && input.templateId !== (quote.documentTemplateId ?? null)) {
      // Issue #1922 — the send's `source` and `extensions` go to this first
      // Command too, so an unclaimed key is refused before the template is
      // written. The consequence: should `quote_request.set_document_template`
      // or `quote_request.send_document` become hookable, a send that changes
      // the template needs each key claimed on both actions.
      await this.deps.commandBus.run(
        makeSetDocumentTemplateCommand(
          {
            quoteRequestId: id,
            documentTemplateId: input.templateId,
            ...(options.source !== undefined ? { source: options.source } : {}),
            ...(options.extensions ? { extensions: options.extensions } : {}),
          },
          this.commandDeps(choices),
        ),
      );
    }
    const templateId = input.templateId ?? quote.documentTemplateId ?? undefined;

    const [arranged, events, separators, revision] = await Promise.all([
      loadArrangedQuoteLines(em, quote.id),
      em.find(QuoteRequestEvent, { quoteRequestId: quote.id }, { orderBy: { createdAt: 'asc' } }),
      // Spec 208 (FR-023) — printed as divider rows among the lines.
      loadQuoteSeparators(em, quote.id),
      // Issue #3423 — the revision's day is the date the quote prints.
      em.findOne(QuoteRequestRevision, { quoteRequestId: quote.id, revisionNumber: quote.currentRevisionNumber }),
    ]);
    const items = arranged.lines;
    const language =
      input.language ??
      (await this.deps.builder.suggestedLanguage(
        quote.salesChannelId,
        (await this.deps.customerAccounts.findById(quote.customerAccountId))?.preferredLanguage,
      ));
    const data = await this.deps.builder.build({
      quote,
      lines: items,
      groups: arranged.groups.map(toLineGroup),
      separators: orderSeparators(separators, arranged.groups).map(toSeparatorReply),
      language,
      revisedAt: revision?.createdAt ?? null,
      proposals: await submissionRecordProposals(em, items, events),
    });

    let result: DocumentRenderResult;
    try {
      result = await this.deps.renderPort().render({
        documentType: QUOTE_REQUEST_DOCUMENT_TYPE,
        salesChannelId: quote.salesChannelId ?? null,
        language,
        data,
        ...(templateId !== undefined ? { templateId } : {}),
      });
    } catch (error) {
      // Logged with the quote and re-thrown untouched — the facility already
      // named the block; a presence answer passes through as it came.
      if (error instanceof HttpError && error.code === ERROR_CODES.DOCUMENT_RENDER_FAILED) {
        this.deps.log('[quote_requests] the quote PDF could not be produced', {
          quoteRequestId: quote.id,
          templateId: templateId ?? null,
          blockName: (error.details as { blockName?: unknown } | undefined)?.blockName ?? null,
        });
      }
      throw error;
    }
    const templateName = result.templateId
      ? (choices.templates.find((template) => template.id === result.templateId)?.name ?? null)
      : null;
    return { result, fileName: quotePdfFileName(quote.businessId), templateName, quote, language, data };
  }

  /**
   * Route Q4 — e-mail the PDF to 1–5 recipients through the *Quote request PDF*
   * e-mail (owner answer Q4). Also `quoteRequestCommandPort.sendDocument`
   * (issue #1824), whose caller may be the system (`adminUserId: null`) and may
   * name its `source` and command-hook `extensions`.
   */
  async send(
    ctx: QuoteRequestOperator,
    id: string,
    body: QuoteRequestPdfSendRequest,
    options: { source?: string | undefined; extensions?: Readonly<Record<string, unknown>> | undefined } = {},
  ): Promise<QuoteRequestPdfSendResult> {
    // `specs/192-quote-request-draft-share/` (FR-007) — refused before anything
    // is rendered; the Command checks again inside its transaction.
    assertSharedForSend(await this.findVisible(this.deps.emFactory(), ctx, id));
    const rendered = await this.render(
      ctx,
      id,
      {
        ...(body.templateId !== undefined ? { templateId: body.templateId } : {}),
        ...(body.language !== undefined ? { language: body.language } : {}),
      },
      options,
    );
    const limit = this.deps.maxAttachmentBytes?.() ?? QUOTE_REQUEST_PDF_LIMITS.maxAttachmentBytes;
    if (rendered.result.bytes.byteLength > limit) {
      throw new HttpError(422, ERROR_CODES.QUOTE_REQUEST_PDF_TOO_LARGE, 'The quote PDF is too large to send by e-mail.', {
        maxBytes: limit,
      });
    }
    const { quote, data } = rendered;
    const message = body.message?.trim() ? body.message.trim() : null;
    const outcome = await this.deps.commandBus.run(
      makeSendDocumentCommand(
        {
          quoteRequestId: id,
          sendId: randomUUID(),
          pdf: {
            bytes: rendered.result.bytes,
            fileName: rendered.fileName,
            templateId: rendered.result.templateId,
            templateName: rendered.templateName,
          },
          language: rendered.language,
          salesChannelId: quote.salesChannelId ?? null,
          recipients: body.recipients,
          message,
          roleLabel: ctx.roleLabel,
          ...(options.source !== undefined ? { source: options.source } : {}),
          ...(options.extensions ? { extensions: options.extensions } : {}),
          // Nested, as the e-mail's `{{var quote.number}}` directives read them.
          variables: {
            quote: {
              number: quote.businessId,
              validUntil: formatQuoteDate(
                quote.expiresAt?.toISOString() ?? null,
                rendered.language,
                await this.deps.timeZone(quote.salesChannelId ?? null),
              ),
            },
            customer: { name: data.buyer.customerName ?? '' },
            salesRep: { name: data.salesRep?.name ?? '', email: data.salesRep?.email ?? '' },
            channel: { name: data.channel?.name ?? '' },
            message: message ?? '',
          },
        },
        this.commandDeps(),
      ),
    );
    return {
      sent: outcome.sent,
      failed: outcome.failed,
      templateId: rendered.result.templateId,
      templateSource: rendered.result.source,
      requestedTemplateMissing: rendered.result.requestedTemplateMissing,
    };
  }
}
