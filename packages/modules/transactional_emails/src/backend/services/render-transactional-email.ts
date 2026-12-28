import { renderDirectives } from '@endora-commerce/email-components/directives/directive-engine';
import {
  emailBlockRendering,
  type EmailBlockFailureReporter,
  type EmailBlockRenderers,
} from '@endora-commerce/email-components/render/block-renderers';
import type { EmailLayoutTexts } from '@endora-commerce/email-components/defaults/layout-texts';
import type { EmailOrderLabelOverrides } from '@endora-commerce/email-components/render/order-labels';
import { renderEmailHtml } from '@endora-commerce/email-components/render/render-email-html';
import { renderEmailText } from '@endora-commerce/email-components/render/render-email-text';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';

export interface RenderedTransactionalEmail {
  subject: string;
  html: string;
  text: string;
}

export interface RenderTransactionalEmailInput {
  readonly subject: string;
  readonly content: PuckDataTree | null | undefined;
  readonly embeds: { blocks: Record<string, PuckDataTree>; templates: Record<string, PuckDataTree> };
  readonly branding: { readonly logoUrl: string; readonly accentColor: string };
  readonly variables: Record<string, unknown>;
  readonly language: string;
  /**
   * The e-mail block renderers the composed modules contributed
   * (`specs/141-module-block-renderers/`), **read per render**: the table
   * leaves out a module an operator switched off, so a function is what makes
   * a flip take effect on the next message with no restart.
   */
  readonly blockRenderers?: () => EmailBlockRenderers;
  /** Told about a contributed block that threw; the message still renders. */
  readonly onBlockFailure?: EmailBlockFailureReporter;
  /**
   * The order labels resolved in the message's language (issue #2457); a field
   * absent here is `email-components`' built-in label for `language`.
   */
  readonly orderLabels?: EmailOrderLabelOverrides;
  /** The default footer in the message's language and the shop's name (issue #3076). */
  readonly layoutTexts?: EmailLayoutTexts;
}

/**
 * Tree → e-mail-safe HTML and plain text, then the directives.
 *
 * The pure half of `TransactionalEmailService.renderWith`, on its own so the
 * send path and the admin preview — both go through it — are one statement of
 * what a message is, and so it is testable without a database.
 */
export function renderTransactionalEmail(
  input: RenderTransactionalEmailInput,
): RenderedTransactionalEmail {
  const ctx: Record<string, unknown> = {
    ...input.variables,
    branding: {
      logoUrl: input.branding.logoUrl,
      accentColor: input.branding.accentColor,
      shopName: input.layoutTexts?.shopName ?? '',
    },
  };
  // The name goes in as a variable, so nothing an operator typed is read as a directive.
  const layoutTexts: EmailLayoutTexts = {
    ...input.layoutTexts,
    ...(input.layoutTexts?.shopName ? { shopName: '{{var branding.shopName}}' } : {}),
  };
  const contributed = emailBlockRendering(input.blockRenderers?.(), input.onBlockFailure);
  const html = renderDirectives(
    renderEmailHtml(input.content, {
      embeds: input.embeds,
      accentColor: input.branding.accentColor,
      language: input.language,
      ...(input.orderLabels ? { orderLabels: input.orderLabels } : {}),
      layoutTexts,
      ...contributed,
    }),
    ctx,
    { escape: true },
  );
  const text = renderDirectives(
    renderEmailText(input.content, {
      embeds: input.embeds,
      accentColor: input.branding.accentColor,
      language: input.language,
      ...(input.orderLabels ? { orderLabels: input.orderLabels } : {}),
      layoutTexts,
      ...contributed,
    }),
    ctx,
  );
  const subject = renderDirectives(input.subject, ctx);
  return { subject, html, text };
}
