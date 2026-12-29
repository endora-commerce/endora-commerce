/**
 * TransactionalEmailService — feature 047 (US1/US2/US4).
 *
 * Implements the TransactionalEmailSender port: resolve effective subject +
 * content (channel -> global -> default), resolve embeds, render email-safe HTML
 * + plain text, substitute variables (Magento-style directives, HTML-escaped in
 * HTML), and send through the shared Mailer. Also powers the admin list/detail,
 * save/reset content, and preview endpoints.
 */

import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  LANGUAGE_FALLBACK,
  type AdminI18nTranslatePort,
  type EmailVariableDescriptor,
  type EmailEmbedPreview,
  type EmailEmbedPreviewQuery,
  type PreviewEmailResponse,
  type TranslationLanguage,
  type ResolvedEmailContent,
  type TransactionalEmailDetail,
  type TransactionalEmailSender,
  type TransactionalEmailSendInput,
  type TransactionalEmailSummary,
  type TransactionalSendOutcome,
} from '@endora-commerce/contracts';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';
import {
  resolveCatalogLinks,
  type EmailCatalogLinkResolver,
  type EmailCatalogLinks,
} from '@endora-commerce/email-components/tree/catalog-links';
import { LAYOUT_TEXT_KEYS, type EmailLayoutTexts } from '@endora-commerce/email-components/defaults/layout-texts';
import {
  ORDER_LABEL_KEYS,
  type OrderSummaryColumnLabels,
} from '@endora-commerce/email-components/render/order-labels';
import type {
  EmailBlockFailureReporter,
  EmailBlockRenderers,
} from '@endora-commerce/email-components/render/block-renderers';
import { HttpError } from '@endora-commerce/platform/http';
import type {
  EmailDeliveryRecorder,
  EmailDeliveryReason,
  EmailMailerPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { messageLanguageOf, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { TransactionalEmail } from '../entities/transactional-email.entity.js';
import { TransactionalEmailContent } from '../entities/transactional-email-content.entity.js';
import type { ContentResolver} from './content-resolver.js';
import { type ResolvedContent } from './content-resolver.js';
import { editableContentLanguages, openingContentLanguage, type ChannelContentLanguages } from './content-language.js';
import type { EmailAssetVisibility } from './linkable-assets.js';
import type { BrandingService} from './branding.service.js';
import { type ResolvedBranding } from './branding.service.js';
import type { EmbedResolver } from './embed-resolver.js';
import type { EmailDefaultsRegistry } from './email-defaults-registry.js';
import {
  FIRST_PARTY_EMAIL_NAMES,
  unknownEmailComponents,
  type EmailSafeNames,
} from './email-safe-components.js';
import { renderTransactionalEmail } from './render-transactional-email.js';
import { makeResetEmailContentCommand, makeSaveEmailContentCommand } from '../commands/email-content.commands.js';


/**
 * A missing transport is a deployment fact, not a per-message one: it holds for
 * every send until someone fixes the composition. The guard is deliberately
 * **per process** (module scope, never reset) so a misconfigured deployment
 * gets one line instead of one per email.
 */
let noTransportWarned = false;

export interface SaveContentInput {
  subject: string;
  content: PuckDataTree;
  expectedVersion?: number;
}

export interface RenderResult {
  subject: string;
  html: string;
  text: string;
}

export interface TransactionalEmailServiceDeps {
  emFactory: () => EntityManager;
  contentResolver: ContentResolver;
  branding: BrandingService;
  embeds: EmbedResolver;
  /**
   * The owner ledger the admin projection reads for the per-email protection
   * (issue #89). Required rather than optional: an absent registry would make
   * every email report itself deactivatable, which is the one wrong answer —
   * the admin would offer a switch for `email_verification` and the write path
   * would refuse it.
   */
  defaults: EmailDefaultsRegistry;
  /**
   * The transport, named by `email`'s published contract since feature 075's
   * Phase C. `email` registers it ungated and declares itself
   * non-deactivatable, so this edge has no absent state to fail closed onto —
   * the `undefined` below is a composition that wired no transport at all,
   * which `send` reports as `no_transport`.
   */
  mailer?: EmailMailerPort;
  /**
   * Where the three outcomes decided **before** the transport are recorded
   * (D-59). Optional: a composition with no recorder loses the row, not the
   * send, which is the same tolerance the recorder itself states.
   */
  deliveryRecorder?: EmailDeliveryRecorder;
  /**
   * Issue #2474 — runs the `transactional_email.content.*` Commands, which
   * record a body's save or reset and its one audit entry together.
   */
  commandBus: Pick<CommandBus, 'run'>;
  /**
   * The e-mail block renderers the composed modules contributed (feature 141),
   * read on every render so a module switched off — or back on — changes the
   * next message. Absent: only the first-party blocks render, as before.
   */
  blockRenderers?: () => EmailBlockRenderers;
  /** Told about a contributed block that threw. The message still renders. */
  onBlockFailure?: EmailBlockFailureReporter;
  /** The block names saved content may hold. Absent: the first-party set alone. */
  emailSafeNames?: EmailSafeNames;
  /**
   * `_i18n`'s resolver, through which a variable's `sampleValueKey` is read in
   * the language being edited (issue #560). Absent, or refusing: every sample
   * is the manifest's English literal, which is what it was before the key.
   */
  translator?: AdminI18nTranslatePort;
  /**
   * Issue #1354 — asked before a save stores an asset id none of the e-mail's
   * bodies already held. Absent: a save that adds an id fails closed.
   */
  assets?: EmailAssetVisibility;
  /**
   * Issue #2457 (ruling Q1) — every sales channel's content languages, read per
   * call, which with the e-mail's own languages are the tags it may be edited
   * and stored under. Absent: the e-mail's own languages alone.
   */
  salesChannels?: () => Promise<ReadonlyArray<ChannelContentLanguages>>;
  /** Issue #3076 — the shop's public name on a channel, which stands for the logo in plain text. */
  shopName?: (salesChannelId: string | null) => Promise<string>;
  /** The product and category links of a message, for its channel and language (issue #3269). */
  catalogLinks?: EmailCatalogLinkResolver;
  /** Told about a link lookup that failed; the message still goes out, without those links. */
  onCatalogLinksFailure?: (error: unknown) => void;
}

export class TransactionalEmailService implements TransactionalEmailSender {
  private readonly emFactory: () => EntityManager;
  private readonly contentResolver: ContentResolver;
  private readonly branding: BrandingService;
  private readonly embeds: EmbedResolver;
  private readonly defaults: EmailDefaultsRegistry;
  private readonly mailer: EmailMailerPort | undefined;
  private readonly deliveryRecorder: EmailDeliveryRecorder | undefined;
  private readonly commandBus: Pick<CommandBus, 'run'>;
  private readonly blockRenderers: (() => EmailBlockRenderers) | undefined;
  private readonly onBlockFailure: EmailBlockFailureReporter | undefined;
  private readonly emailSafeNames: EmailSafeNames;
  private readonly translator: AdminI18nTranslatePort | undefined;
  private readonly assets: EmailAssetVisibility | undefined;
  private readonly salesChannels: (() => Promise<ReadonlyArray<ChannelContentLanguages>>) | undefined;
  private readonly shopName: ((salesChannelId: string | null) => Promise<string>) | undefined;
  private readonly catalogLinks: EmailCatalogLinkResolver | undefined;
  private readonly onCatalogLinksFailure: ((error: unknown) => void) | undefined;

  constructor(deps: TransactionalEmailServiceDeps) {
    this.emFactory = deps.emFactory;
    this.contentResolver = deps.contentResolver;
    this.branding = deps.branding;
    this.embeds = deps.embeds;
    this.defaults = deps.defaults;
    this.mailer = deps.mailer;
    this.deliveryRecorder = deps.deliveryRecorder;
    this.commandBus = deps.commandBus;
    this.blockRenderers = deps.blockRenderers;
    this.onBlockFailure = deps.onBlockFailure;
    this.emailSafeNames = deps.emailSafeNames ?? FIRST_PARTY_EMAIL_NAMES;
    this.translator = deps.translator;
    this.assets = deps.assets;
    this.salesChannels = deps.salesChannels;
    this.shopName = deps.shopName;
    this.catalogLinks = deps.catalogLinks;
    this.onCatalogLinksFailure = deps.onCatalogLinksFailure;
  }

  // --- Sending (port) -----------------------------------------------------

  /**
   * Delivers the email and reports what happened. The three outcomes decided
   * before the transport used to be one silent `return`, which left every
   * caller unable to tell an operator's "off" from a code with no template —
   * and suppressing its own fallback for both.
   *
   * Since D-59 each of those three also leaves a **row**. They are the outcomes
   * decided before the transport is reached, so the record `RecordingMailer`
   * writes never gets the chance — and one of them, `deactivated`, is the whole
   * reason the record has to tell a deliberate configuration from an outage.
   * A delivered message is deliberately *not* recorded here: the transport
   * records it, so one send stays one row.
   */
  async send(input: TransactionalEmailSendInput): Promise<TransactionalSendOutcome> {
    if (!this.mailer) {
      if (!noTransportWarned) {
        noTransportWarned = true;
        console.warn(
          '[transactional_emails] no mailer configured — transactional emails are not being delivered (logged once per process).',
        );
      }
      await this.recordNotSent(input, 'failed', 'no_transport');
      return { status: 'no_transport' };
    }
    const em = this.emFactory();
    const email = await em.findOne(TransactionalEmail, { code: input.code });
    // No definition: the caller may still have a legacy in-code builder for
    // this code. Deactivated: the operator chose silence, so nothing goes out.
    if (!email) {
      await this.recordNotSent(input, 'failed', 'no_definition');
      return { status: 'no_definition' };
    }
    if (!email.active) {
      await this.recordNotSent(input, 'suppressed', 'deactivated');
      return { status: 'deactivated' };
    }

    const fallbackLanguage = email.languages[0];
    const resolved = await this.contentResolver.resolve(em, email, {
      salesChannelId: input.salesChannelId,
      language: input.language,
      ...(fallbackLanguage ? { fallbackLanguage } : {}),
    });
    const branding = await this.branding.resolve(input.salesChannelId);
    const rendered = await this.renderWith(em, resolved, branding, input.variables, {
      salesChannelId: input.salesChannelId,
      language: resolved.language,
      ...(fallbackLanguage ? { fallbackLanguage } : {}),
    });

    // The transport's answer is passed on where a caller can act on it, and
    // only there.
    //
    // `logged` is passed on (issue #186): the console driver wrote the message
    // to the process log and no mail server ever saw it, so answering `sent`
    // made every caller that records a delivery record one that did not happen.
    //
    // `suppressed` (D-59) is deliberately still answered as `sent`, and this is
    // the decision rather than an oversight: its one reason is
    // `duplicate_message_id`, meaning this exact message id was already
    // accepted. What `TransactionalSendOutcome` exists to tell a caller is
    // whether it may fall back to its own in-code builder, and that answer does
    // not permit it. The row is not lost either — `RecordingMailer` writes the
    // `suppressed` delivery record before returning.
    const transportOutcome = await this.mailer.send({
      messageId: input.messageId,
      to: input.to,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
      // What the delivery record needs and only this layer holds: the code the
      // message was rendered from, the channel it was rendered for, and the
      // document it delivers.
      kind: input.code,
      salesChannelId: input.salesChannelId,
      ...(input.document ? { document: input.document } : {}),
      ...(input.attachments ? { attachments: input.attachments } : {}),
      // Issue #3029 — the address of the mail program's unsubscribe button, as the sender gave it.
      ...(input.listUnsubscribe ? { listUnsubscribe: input.listUnsubscribe } : {}),
      ...(input.meta ? { meta: input.meta } : {}),
    });
    return transportOutcome.status === 'logged' ? { status: 'logged' } : { status: 'sent' };
  }

  /**
   * One row for a message this layer decided not to send.
   *
   * No `catch`: the recorder answers `null` for a row it could not write and
   * never throws (its own contract), so there is nothing here to contain — and
   * a `catch` around a collaborator another module owns is how a presence
   * answer stops travelling.
   */
  private async recordNotSent(
    input: TransactionalEmailSendInput,
    status: 'suppressed' | 'failed',
    reason: EmailDeliveryReason,
  ): Promise<void> {
    await this.deliveryRecorder?.record({
      messageId: input.messageId,
      recipient: input.to,
      kind: input.code,
      status,
      reason,
      salesChannelId: input.salesChannelId,
      ...(input.document
        ? { documentType: input.document.type, documentId: input.document.id }
        : {}),
      ...(input.meta ? { context: input.meta } : {}),
    });
  }

  // --- Rendering ----------------------------------------------------------

  private async renderWith(
    em: EntityManager,
    resolved: ResolvedContent,
    branding: ResolvedBranding,
    variables: Record<string, unknown>,
    scope: { salesChannelId: string | null; language: string; fallbackLanguage?: string },
  ): Promise<RenderResult> {
    const { content, embeds } = await resolveCatalogLinks(
      { content: resolved.content, embeds: await this.embeds.resolve(em, resolved.content, scope) },
      { salesChannelId: scope.salesChannelId, language: scope.language },
      this.catalogLinks && ((ids) => this.linksOrNone(ids)),
    );
    const summaryColumns = await this.orderSummaryColumns(scope);
    return renderTransactionalEmail({
      subject: resolved.subject,
      content,
      embeds,
      branding,
      variables,
      language: scope.language,
      ...(summaryColumns ? { orderLabels: { summaryColumns } } : {}),
      layoutTexts: await this.layoutTexts(scope),
      ...(this.blockRenderers ? { blockRenderers: this.blockRenderers } : {}),
      ...(this.onBlockFailure ? { onBlockFailure: this.onBlockFailure } : {}),
    });
  }

  /**
   * Issue #3269 — the links to the products and categories a message shows. One that could not be
   * looked up goes out without them: an order confirmation is worth more than the links in it.
   */
  private async linksOrNone(input: Parameters<EmailCatalogLinkResolver>[0]): Promise<EmailCatalogLinks> {
    try {
      return await this.catalogLinks!(input);
    } catch (error) {
      rethrowIfModuleDisabled(error);
      this.onCatalogLinksFailure?.(error);
      return { products: new Map(), categories: new Map() };
    }
  }

  /**
   * Issue #2457 — the order summary's column headers in the message's language,
   * from the `core` bundle on the message's sales channel. A key the bundle
   * cannot answer and a resolver that throws leave `email-components`' built-in
   * header for that column; no resolver leaves all four.
   */
  private async orderSummaryColumns(scope: {
    salesChannelId: string | null;
    language: string;
  }): Promise<Partial<OrderSummaryColumnLabels> | undefined> {
    return this.coreTexts(ORDER_LABEL_KEYS.summaryColumns, scope);
  }

  /** Issue #3076 — the default footer in the message's language, and the shop's name for the logo. */
  private async layoutTexts(scope: { salesChannelId: string | null; language: string }): Promise<EmailLayoutTexts> {
    const shopName = (await this.shopName?.(scope.salesChannelId)) ?? '';
    return { ...(await this.coreTexts(LAYOUT_TEXT_KEYS, scope)), ...(shopName ? { shopName } : {}) };
  }

  /**
   * Texts of the `core` bundle in the message's language, on its sales channel.
   * One the bundle cannot answer is left out, and the built-in one stands.
   */
  private async coreTexts<Field extends string>(
    keys: Readonly<Record<Field, string>>,
    scope: { salesChannelId: string | null; language: string },
  ): Promise<Partial<Record<Field, string>> | undefined> {
    const translator = this.translator;
    if (!translator) return undefined;
    const bundleLanguage = messageLanguageOf(scope.language);
    const texts: Partial<Record<Field, string>> = {};
    for (const field of Object.keys(keys) as Field[]) {
      const key = keys[field];
      try {
        const value = await translator.translate('core', key, bundleLanguage, undefined, {
          channel: scope.salesChannelId,
        });
        if (value !== `core.${key}` && value !== '') texts[field] = value;
      } catch {
        // The built-in text is the answer to an unreachable bundle.
      }
    }
    return texts;
  }

  // --- Admin: list / detail ----------------------------------------------

  /**
   * Whether an operator may switch this one email off (issue #89).
   *
   * Resolved from the registry on every read rather than persisted on the row:
   * the declaration is shipped code owned by the sending module, so a stored
   * copy would go stale the moment that module changed its mind, and the
   * reconciler would have one more column to fight over.
   */
  private protectionOf(code: string): {
    deactivatable: boolean;
    nonDeactivatableReason: string | null;
  } {
    const reason = this.defaults.nonDeactivatableReasonOf(code);
    return { deactivatable: reason === null, nonDeactivatableReason: reason };
  }

  /**
   * Issue #1809 — one of the sending module's declared sentences in the
   * reader's language: the name and description from its manifest, the
   * protection reason from its defaults. They are platform prose and the
   * response's reader has a language, so the backend translates
   * (`specs/conventions/module-i18n.md`, case 1), from the sending module's
   * bundle under `transactionalEmails.<code>.<field>`. English, no reader, no
   * resolver, a missing entry and a refusing resolver all answer the declared
   * English: a list is never rendered with a key in it.
   */
  private async declaredText(
    email: Pick<TransactionalEmail, 'code' | 'ownerModule'>,
    field: 'name' | 'description' | 'reason',
    declared: string,
    reader: TranslationLanguage | undefined,
  ): Promise<string> {
    const translator = this.translator;
    if (!translator || !reader || reader === LANGUAGE_FALLBACK) return declared;
    const key = `transactionalEmails.${email.code}.${field}`;
    try {
      const value = await translator.translate(email.ownerModule, key, reader);
      return value === `${email.ownerModule}.${key}` || value === '' ? declared : value;
    } catch {
      return declared;
    }
  }

  /** The name, description and protection of one e-mail, in the reader's language. */
  private async declaredFor(
    email: TransactionalEmail,
    reader: TranslationLanguage | undefined,
  ): Promise<{ name: string; description: string | null; deactivatable: boolean; nonDeactivatableReason: string | null }> {
    const protection = this.protectionOf(email.code);
    return {
      name: await this.declaredText(email, 'name', email.name, reader),
      description:
        email.description === null ? null : await this.declaredText(email, 'description', email.description, reader),
      deactivatable: protection.deactivatable,
      nonDeactivatableReason:
        protection.nonDeactivatableReason === null
          ? null
          : await this.declaredText(email, 'reason', protection.nonDeactivatableReason, reader),
    };
  }

  private async summarize(
    em: EntityManager,
    email: TransactionalEmail,
    reader?: TranslationLanguage,
  ): Promise<TransactionalEmailSummary> {
    const globalCount = await em.count(TransactionalEmailContent, { emailId: email.id, salesChannelId: null });
    const channelCount = await em.count(TransactionalEmailContent, { emailId: email.id, salesChannelId: { $ne: null } });
    const { name, deactivatable, nonDeactivatableReason } = await this.declaredFor(email, reader);
    return {
      code: email.code,
      name,
      ownerModule: email.ownerModule,
      group: email.groupCode,
      active: email.active,
      languages: email.languages,
      hasGlobalOverride: globalCount > 0,
      hasChannelOverride: channelCount > 0,
      deactivatable,
      nonDeactivatableReason,
    };
  }

  /** `reader` is the language the response is read in (issue #1809); absent reads English. */
  async list(reader?: TranslationLanguage): Promise<TransactionalEmailSummary[]> {
    const em = this.emFactory();
    const emails = await em.find(TransactionalEmail, {}, { orderBy: { name: 'asc' } });
    const out: TransactionalEmailSummary[] = [];
    for (const e of emails) {
      out.push(await this.summarize(em, e, reader));
    }
    return out;
  }

  /**
   * One email's summary, re-read from the database.
   *
   * The activation route answers with this rather than with what it just
   * wrote — the flip runs on the Command Bus's own forked EM, so the only
   * honest report of the committed state is a fresh read. Hence `refresh`
   * rather than `em.clear()`: the request-scoped identity map may hold entities
   * the auth guard put there, and discarding those to re-read one row is a
   * wider blast radius than the question needs.
   */
  async summary(code: string, reader?: TranslationLanguage): Promise<TransactionalEmailSummary> {
    const em = this.emFactory();
    const email = await em.findOne(TransactionalEmail, { code }, { refresh: true });
    if (!email) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Transactional email "${code}" not found.`);
    return this.summarize(em, email, reader);
  }

  private async loadEmailOrThrow(em: EntityManager, code: string): Promise<TransactionalEmail> {
    const email = await em.findOne(TransactionalEmail, { code });
    if (!email) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Transactional email "${code}" not found.`);
    return email;
  }

  /**
   * `language` is the content language being edited; `reader` is the language
   * the admin reads the screen in (issue #1809), which names the e-mail and,
   * where no `language` is named, chooses the body it opens with (issue #3241).
   */
  async getDetail(
    code: string,
    salesChannelId: string | null,
    language?: string,
    reader?: TranslationLanguage,
  ): Promise<TransactionalEmailDetail> {
    const em = this.emFactory();
    const email = await this.loadEmailOrThrow(em, code);
    const channels = this.salesChannels ? await this.salesChannels() : [];
    const editableLanguages = editableContentLanguages(email.languages, channels);
    const contentLanguages = await this.contentResolver.storedLanguages(em, email, salesChannelId);
    const lang =
      language ??
      openingContentLanguage(
        contentLanguages,
        editableLanguages,
        reader,
        channels.find((channel) => (salesChannelId === null ? channel.systemDefault : channel.id === salesChannelId))
          ?.defaultLanguage,
      ) ??
      email.languages[0] ??
      'en-US';
    const fallbackLanguage = email.languages[0];
    const resolved = await this.contentResolver.resolve(em, email, {
      salesChannelId,
      language: lang,
      ...(fallbackLanguage ? { fallbackLanguage } : {}),
    });
    const globalCount = await em.count(TransactionalEmailContent, { emailId: email.id, salesChannelId: null });
    const channelCount = await em.count(TransactionalEmailContent, { emailId: email.id, salesChannelId: { $ne: null } });
    const defaultContentTree =
      (email.defaultContent as { languages?: Record<string, unknown> }).languages?.[lang] ?? { root: { props: {} }, content: [] };

    // Issue #3779 — the language that answered goes out with the text: a language with no text is
    // answered with the send's fallback, which an editor must not show under the language's name.
    const effective: ResolvedEmailContent = {
      subject: resolved.subject,
      content: resolved.content,
      source: resolved.source,
      version: resolved.version,
      language: resolved.language,
    };

    const declared = await this.declaredFor(email, reader);
    return {
      code: email.code,
      name: declared.name,
      ownerModule: email.ownerModule,
      group: email.groupCode,
      description: declared.description,
      active: email.active,
      languages: email.languages,
      editableLanguages,
      contentLanguages,
      variables: await this.localizedVariables(email, lang),
      scope: { salesChannelId, language: lang },
      effective,
      default: { subject: email.defaultSubject[lang] ?? '', content: defaultContentTree as PuckDataTree },
      hasGlobalOverride: globalCount > 0,
      hasChannelOverride: channelCount > 0,
      deactivatable: declared.deactivatable,
      nonDeactivatableReason: declared.nonDeactivatableReason,
    };
  }

  /**
   * Issue #2457 (ruling Q1) — the tags this e-mail may be edited and stored
   * under: its own languages, then every content language of a sales channel,
   * each while its primary language is an enabled translation language.
   */
  private async editableLanguagesOf(email: Pick<TransactionalEmail, 'languages'>): Promise<string[]> {
    const channels = this.salesChannels ? await this.salesChannels() : [];
    return editableContentLanguages(email.languages, channels);
  }

  // --- Admin: save / reset -----------------------------------------------

  private validateContent(content: PuckDataTree): void {
    const unknown = unknownEmailComponents(content, this.emailSafeNames());
    if (unknown.length > 0) {
      throw new HttpError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        `Email content contains non-email-safe components: ${unknown.join(', ')}`,
      );
    }
  }

  /**
   * Runs `transactional_email.content.saved`. An empty subject and a tree
   * holding a non-email-safe component are refused before the Command opens a
   * transaction; the rest of the refusals roll it back.
   */
  async saveContent(
    code: string,
    scope: { salesChannelId: string | null; language: string },
    input: SaveContentInput,
  ): Promise<ResolvedEmailContent> {
    if (!input.subject.trim()) {
      throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Subject is required.');
    }
    this.validateContent(input.content);
    return this.commandBus.run(
      makeSaveEmailContentCommand(code, scope, input, {
        editableLanguagesOf: (email) => this.editableLanguagesOf(email),
        assets: this.assets,
      }),
    );
  }

  /**
   * Runs `transactional_email.content.reset`, then answers with what the scope
   * inherits. A scope with no stored body writes and records nothing.
   */
  async resetContent(
    code: string,
    scope: { salesChannelId: string | null; language: string },
  ): Promise<ResolvedEmailContent> {
    await this.commandBus.run(makeResetEmailContentCommand(code, scope));
    const em = this.emFactory();
    const email = await this.loadEmailOrThrow(em, code);
    const fallbackLanguage = email.languages[0];
    const resolved = await this.contentResolver.resolve(em, email, {
      salesChannelId: scope.salesChannelId,
      language: scope.language,
      ...(fallbackLanguage ? { fallbackLanguage } : {}),
    });
    return {
      subject: resolved.subject,
      content: resolved.content,
      source: resolved.source,
      version: resolved.version,
      language: resolved.language,
    };
  }

  // --- Admin: preview -----------------------------------------------------

  async preview(
    code: string,
    input: { salesChannelId: string | null; language?: string; draftSubject?: string; draftContent?: PuckDataTree },
  ): Promise<PreviewEmailResponse> {
    const em = this.emFactory();
    const email = await this.loadEmailOrThrow(em, code);
    const lang = input.language ?? email.languages[0] ?? 'en-US';
    const fallbackLanguage = email.languages[0];

    let resolved: ResolvedContent;
    if (input.draftContent !== undefined || input.draftSubject !== undefined) {
      const base = await this.contentResolver.resolve(em, email, {
        salesChannelId: input.salesChannelId,
        language: lang,
        ...(fallbackLanguage ? { fallbackLanguage } : {}),
      });
      resolved = {
        subject: input.draftSubject ?? base.subject,
        content: input.draftContent ?? base.content,
        source: base.source,
        version: base.version,
        language: lang,
      };
    } else {
      resolved = await this.contentResolver.resolve(em, email, {
        salesChannelId: input.salesChannelId,
        language: lang,
        ...(fallbackLanguage ? { fallbackLanguage } : {}),
      });
    }

    const branding = await this.branding.resolve(input.salesChannelId);
    // Sample data drives the preview (FR-024).
    const variables = this.sampleVariables(await this.localizedVariables(email, lang));
    // Issue #3776 — the embeds in the language of the body that answered, as the send has them.
    const rendered = await this.renderWith(em, resolved, branding, variables, {
      salesChannelId: input.salesChannelId,
      language: resolved.language,
      ...(fallbackLanguage ? { fallbackLanguage } : {}),
    });
    return { subject: rendered.subject, html: rendered.html, text: rendered.text };
  }

  /**
   * Issue #3776 — every block and template as a send on `salesChannelId` in `language` would draw
   * it, with the language each is drawn in: what the editor's preview shows, so it shows what the
   * send renders. `fallbackLanguage` is the e-mail's first language, the send's safety net.
   */
  async previewEmbeds(input: EmailEmbedPreviewQuery): Promise<EmailEmbedPreview> {
    return this.embeds.resolveAll(this.emFactory(), {
      salesChannelId: input.salesChannelId ?? null,
      language: input.language,
      ...(input.fallbackLanguage ? { fallbackLanguage: input.fallbackLanguage } : {}),
    });
  }

  /**
   * Issue #560 — the declared variables with every `sampleValueKey` resolved in
   * `language` (a BCP-47 content language, read as its primary language when
   * that is an enabled translation language and as English otherwise, #2457). The key is relative to the declaring module's namespace,
   * which is the e-mail's `ownerModule`. A key that resolves to the resolver's
   * `moduleId.key` placeholder, a resolver that throws and an unwired one all
   * leave the manifest's `sampleValue` standing: a preview with an English
   * example is a lesser preview, never a failed one.
   */
  private async localizedVariables(
    email: TransactionalEmail,
    language: string,
  ): Promise<EmailVariableDescriptor[]> {
    const translator = this.translator;
    const variables = email.variables ?? [];
    if (!translator) return variables;
    const bundleLanguage = messageLanguageOf(language);
    return Promise.all(
      variables.map(async (variable) => {
        const key = variable.sampleValueKey;
        if (!key) return variable;
        try {
          const value = await translator.translate(email.ownerModule, key, bundleLanguage);
          return value === `${email.ownerModule}.${key}` ? variable : { ...variable, sampleValue: value };
        } catch {
          return variable;
        }
      }),
    );
  }

  private sampleVariables(
    variables: ReadonlyArray<{ key: string; sampleValue?: string | undefined }>,
  ): Record<string, unknown> {
    // Prefer shared helper (JSON sampleValue for lists like order.items).
    // Local inline fallback mirrors packages/email-components sample-variables.
    const ctx: Record<string, unknown> = {};
    for (const v of variables) {
      const parts = v.key.split('.');
      let cur = ctx;
      for (let i = 0; i < parts.length - 1; i += 1) {
        const part = parts[i];
        if (!part) continue;
        if (typeof cur[part] !== 'object' || cur[part] === null || Array.isArray(cur[part])) {
          cur[part] = {};
        }
        cur = cur[part] as Record<string, unknown>;
      }
      const leaf = parts[parts.length - 1];
      if (!leaf) continue;
      const raw = v.sampleValue;
      if (raw == null || raw === '') {
        cur[leaf] = `{${v.key}}`;
        continue;
      }
      const trimmed = raw.trim();
      if (
        (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']'))
      ) {
        try {
          cur[leaf] = JSON.parse(trimmed) as unknown;
          continue;
        } catch {
          /* fall through */
        }
      }
      cur[leaf] = raw;
    }
    return ctx;
  }
}

