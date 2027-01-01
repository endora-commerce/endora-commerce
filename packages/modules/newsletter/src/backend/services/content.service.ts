import {
  emailBlockRendering,
  type EmailBlockFailureReporter,
  type EmailBlockRenderers,
} from '@endora-commerce/email-components/render/block-renderers';
import { renderEmailHtml } from '@endora-commerce/email-components/render/render-email-html';
import { renderEmailText } from '@endora-commerce/email-components/render/render-email-text';
import { resolveCatalogLinks, type EmailCatalogLinkResolver } from '@endora-commerce/email-components/tree/catalog-links';
import { renderDirectives } from '@endora-commerce/email-components/directives/directive-engine';
import {
  newsletterLayoutTexts,
  renderWithUnsubscribeLink,
} from '@endora-commerce/email-components/defaults/newsletter-footer';
import type { EmailLayoutTexts } from '@endora-commerce/email-components/defaults/layout-texts';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { memoisedCatalogLinks } from './catalog-links-memo.js';
import { footerTextsOfMailing, type MailingFooterTexts, type NewsletterFooterTexts } from './footer-texts.js';

/**
 * Newsletter content rendering (feature 048, research R2/R4). Reuses the shared
 * `@endora-commerce/email-components` renderer + directive engine wholesale, so newsletter
 * mail is visually identical to transactional mail. This module owns only the
 * per-recipient variable context and the compose-with-blocks step.
 */
export type ContentTree = Record<string, unknown>;

export interface EmailEmbeds {
  blocks: Record<string, ContentTree>;
  templates: Record<string, ContentTree>;
}

export interface RenderContext {
  /** Flat variable map merged into the directive context (subscriber.*, customFields.*, channel.*). */
  variables: Record<string, unknown>;
  /** Mandatory unsubscribe link (FR-029). */
  unsubscribeUrl: string;
}

export interface RenderInput {
  subject: string;
  content: ContentTree;
  embeds?: EmailEmbeds;
  accentColor?: string;
  /** The mailing this message is one of: all of them have the same footer texts. Absent for a message of its own. */
  mailingId?: string;
  /** The language of the campaign or automation: the document declares it, and the line below is in it. */
  language?: string;
  /** The channel whose shop the product and category links open; `null` or absent, the default channel's. */
  salesChannelId?: string | null;
  /** The default footer's texts from the bundle; one that is absent is the built-in one. */
  layoutTexts?: EmailLayoutTexts;
  context: RenderContext;
}

/**
 * What every render of one composition shares
 * (`specs/141-module-block-renderers/`).
 */
export interface NewsletterBlockRendering {
  /**
   * The e-mail block renderers the composed modules contributed, **read per
   * render**: the table leaves out a module an operator switched off, so a
   * function is what makes a flip take effect on the next message.
   */
  readonly blockRenderers?: () => EmailBlockRenderers;
  /** Told about a contributed block that threw; the message still renders. */
  readonly onBlockFailure?: EmailBlockFailureReporter;
  /** The product and category links of a message, for its channel and language (issue #3269). */
  readonly catalogLinks?: EmailCatalogLinkResolver;
  /** The default footer's texts in a message's language, at its channel (issue #2520, `footer-texts.ts`). */
  readonly footerTexts?: NewsletterFooterTexts;
}

export interface RenderedNewsletterEmail {
  subject: string;
  html: string;
  text: string;
}

const EMPTY_EMBEDS: EmailEmbeds = { blocks: {}, templates: {} };

/** Reads the active e-mail blocks in one language (`NewsletterEmailBlockService.resolveEmbeds`). */
export type EmailEmbedsResolver = (language: string) => Promise<EmailEmbeds>;

export type EmailBrandingResolver = (
  salesChannelId: string | null,
) => Promise<{ logoUrl: string; accentColor: string }>;

/**
 * Names the platform's default Sales Channel — the accessor a composition
 * binds to `salesChannelResolutionPort.getSystemDefault()` (Principle XII).
 */
export type DefaultChannelIdResolver = () => Promise<string | null>;

/**
 * Merge channel branding into the directive variable map (logo + accent).
 *
 * A campaign or automation with no Sales Channel is branded as the **default**
 * channel (issue #121). "No channel" arrives here as `null` from a freshly
 * created entity and as `undefined` from one read back from its row — the ORM
 * is configured with `forceUndefined`, so a NULL column hydrates as `undefined`
 * whatever the property's declared type says. Passed on unchanged, `undefined`
 * is refused by the settings seam a branding source reads through, which is
 * what answered 500 to a preview and failed the send of the same campaign.
 *
 * With no default-channel accessor, or one that names nothing, the read is the
 * platform-wide one (`null`) — never `undefined`.
 */
export async function withEmailBranding(
  variables: Record<string, unknown>,
  salesChannelId: string | null | undefined,
  resolve?: EmailBrandingResolver,
  resolveDefaultChannelId?: DefaultChannelIdResolver,
): Promise<{ variables: Record<string, unknown>; accentColor?: string }> {
  if (!resolve) return { variables };
  const brandingChannelId = salesChannelId ?? (await resolveDefaultChannelId?.()) ?? null;
  const branding = await resolve(brandingChannelId);
  return {
    variables: {
      ...variables,
      branding: { logoUrl: branding.logoUrl, accentColor: branding.accentColor },
    },
    accentColor: branding.accentColor,
  };
}

/**
 * Pure render: tree → email-safe HTML + plain-text, then resolve `{{var}}` /
 * `{{if}}` / `{{for}}` directives against the recipient context. HTML values
 * are escaped; text values are raw. Missing variables resolve to empty strings
 * (the engine never throws), so no literal `{{...}}` ever ships (FR-028).
 * A part that comes out without the unsubscribe address gets a line with it.
 */
export function renderNewsletterEmail(
  input: RenderInput,
  rendering: NewsletterBlockRendering = {},
): RenderedNewsletterEmail {
  const embeds = input.embeds ?? EMPTY_EMBEDS;
  const directiveCtx: Record<string, unknown> = {
    ...input.context.variables,
    unsubscribeUrl: input.context.unsubscribeUrl,
  };

  const contributed = emailBlockRendering(rendering.blockRenderers?.(), rendering.onBlockFailure);
  const accent = input.accentColor !== undefined ? { accentColor: input.accentColor } : {};
  const language = input.language !== undefined ? { language: input.language } : {};
  const layoutTexts = newsletterLayoutTexts(input.language, input.layoutTexts);
  const options = { embeds, ...accent, ...language, ...contributed, layoutTexts };
  const html = (content: PuckDataTree): string =>
    renderDirectives(renderEmailHtml(content, options), directiveCtx, { escape: true });
  const text = (content: PuckDataTree): string => renderDirectives(renderEmailText(content, options), directiveCtx);
  const content = input.content as unknown as PuckDataTree;
  const url = input.context.unsubscribeUrl;

  return {
    subject: renderDirectives(input.subject, directiveCtx),
    html: renderWithUnsubscribeLink(content, url, html, { escape: true }),
    text: renderWithUnsubscribeLink(content, url, text),
  };
}

export class NewsletterContentService {
  readonly #mailingLinks: EmailCatalogLinkResolver | undefined;
  readonly #mailingFooterTexts: MailingFooterTexts | undefined;

  constructor(private readonly rendering: NewsletterBlockRendering = {}) {
    this.#mailingLinks = rendering.catalogLinks && memoisedCatalogLinks(rendering.catalogLinks);
    this.#mailingFooterTexts = rendering.footerTexts && footerTextsOfMailing(rendering.footerTexts);
  }

  /** Render a campaign/automation email for one recipient of a mailing; its links are looked up once for all of them. */
  render(input: RenderInput): Promise<RenderedNewsletterEmail> {
    const { mailingId } = input;
    const ofMailing = this.#mailingFooterTexts;
    const footerTexts: NewsletterFooterTexts | undefined =
      mailingId !== undefined && ofMailing
        ? (language, salesChannelId) => ofMailing(mailingId, language, salesChannelId)
        : this.rendering.footerTexts;
    return this.#render(input, this.#mailingLinks, footerTexts);
  }

  /** Render one e-mail for the operator, with its links as they are now. */
  renderPreview(input: RenderInput): Promise<RenderedNewsletterEmail> {
    return this.#render(input, this.rendering.catalogLinks, this.rendering.footerTexts);
  }

  /** A failed link lookup rejects: the job is retried, and nobody gets a newsletter without its links. */
  async #render(
    input: RenderInput,
    links: EmailCatalogLinkResolver | undefined,
    footerTexts: NewsletterFooterTexts | undefined,
  ): Promise<RenderedNewsletterEmail> {
    const parts = await resolveCatalogLinks(
      { content: input.content, embeds: input.embeds ?? EMPTY_EMBEDS },
      { salesChannelId: input.salesChannelId ?? null, language: input.language ?? null },
      links,
    );
    // An unreadable bundle leaves the built-in footer on this one e-mail: a mailing goes out with it.
    const layoutTexts = await footerTexts?.(input.language, input.salesChannelId ?? null).catch((error: unknown) => {
      rethrowIfModuleDisabled(error);
      return undefined;
    });
    return renderNewsletterEmail({ ...input, ...parts, ...(layoutTexts ? { layoutTexts } : {}) }, this.rendering);
  }
}
